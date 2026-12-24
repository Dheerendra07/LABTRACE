import { once } from "node:events";
import { Router, type Response } from "express";
import { z } from "zod";
import { env, hasMossCredentials } from "../config/env";
import { readBackup, readBackupFile, restoreOriginal } from "../db/backup-repository";
import { createExperiment, deleteExperiment, findPriorAttempts, getExperiment, listExperiments, updateExperiment } from "../db/experiment-repository";
import { searchEvidence } from "../db/evidence-store";
import {
  addFindingEvidence, createFinding, deleteFinding, dismissConflict, findConflicts, getFinding, listFindings, removeFindingEvidence, reviewFinding
} from "../db/finding-repository";
import { deleteDocument, getDocument, getOriginal, listDocuments, renameDocument, saveSource, type DocumentType } from "../db/library-repository";
import { acknowledgeFlag, addReference, applyRegistry, identifySource, importReferences, listReferences, restingOn } from "../db/paper-repository";
import { checkDatabase, databaseConfigured, withTransaction } from "../db/pool";
import {
  createEntity, createRelation, deleteAnswer, deleteEntity, getAnswer, getMap, getOverview, listActivity, listAnswers, saveAnswer, verifyActivity
} from "../db/workspace-repository";
import { AppError, parse, route, uuidParam } from "../lib/http";
import { receiveFile } from "../lib/upload";
import { principalOf, requireResearcherRole, requireSession, scopeOf } from "../middleware/auth";
import { inferenceRateLimiter, researchRateLimiter, uploadRateLimiter } from "../middleware/rate-limit";
import { buildCitationReferences, checkGrounding, extractKnownCitations, extractPoints, snippetOf, unknownCitationLabels } from "../research/evidence";
import { parseReferences, toBibtex, toRis, type Reference } from "../research/references";
import { findingReport } from "../research/report";
import { retrieve } from "../services/ask";
import { streamAnswer, syncSemanticIndex } from "../services/moss";
import { preparePdf, prepareText, type PreparedSource } from "../services/pdf-ingestion";
import { checkSoon, identifyPdf } from "../services/paper-watch";
import { findWork, findWorks, type RegistryWork } from "../services/registry";

export const researchRouter = Router();

const MAX_PDF_MB = 15;
const text = (max: number) => z.string().trim().max(max);
const uuid = z.string().uuid();
const documentType = z.enum(["paper", "dataset", "lab_note", "experiment_log", "other"]);

researchRouter.get("/status", route(async (_req, res) => {
  res.json({ service: "labtrace-research", databaseConfigured, databaseConnected: await checkDatabase(), mossConfigured: hasMossCredentials() });
}));

// Everything below belongs to one workspace and needs a signed-in member of it.
researchRouter.use(requireSession, researchRateLimiter);
const canWrite = requireResearcherRole;

researchRouter.get("/overview", route(async (_req, res) => { const { workspaceId, userId } = scopeOf(res); res.json(await getOverview(workspaceId, userId)); }));

researchRouter.get("/search", route(async (req, res) => {
  const { q } = parse(z.object({ q: z.string().trim().min(1).max(200) }), req.query);
  const results = await searchEvidence(scopeOf(res).workspaceId, q, 20, { prefix: true });
  res.json({ results: results.map(({ id, sourceType, title, ...item }) => ({ flag: item.flag,
    id, sourceType, title, snippet: snippetOf({ id, sourceType, title, ...item }, 180),
    documentId: item.documentId, version: item.version, page: item.page, outcome: item.outcome, status: item.status
  })) });
}));

// Library ---------------------------------------------------------------------

const receivePdf = receiveFile(MAX_PDF_MB, "PDF_TOO_LARGE", "PDFs");

async function storeSource(res: Response, source: PreparedSource, input: { fileName: string; documentType: DocumentType; documentId?: string }, work: RegistryWork | null = null): Promise<void> {
  const scope = scopeOf(res);
  const saved = await saveSource(scope, source, { ...input, ...(work ? { paper: work } : {}) });
  const flag = work ? await withTransaction((client) => applyRegistry(client, scope.workspaceId, saved.documentId, work)) : null;
  void syncSemanticIndex(scope.workspaceId);
  res.status(201).json({ source: { ...saved, flag, doi: work?.doi ?? null, pageCount: source.pageCount, readablePages: source.readablePages, sha256: source.sha256 } });
}

researchRouter.post("/documents/pdf", canWrite, uploadRateLimiter, receivePdf, route(async (req, res) => {
  if (!req.file) throw new AppError(400, "PDF_REQUIRED", "Choose a PDF to upload.");
  const input = parse(z.object({ documentId: uuid.optional(), documentType: documentType.default("paper") }), req.body);
  // Browsers send UTF-8 file names that multer reads as Latin-1.
  const fileName = Buffer.from(req.file.originalname, "latin1").toString("utf8").replace(/[/\\]/g, "_").slice(0, 240) || "paper.pdf";
  const source = await preparePdf(req.file.buffer, fileName);
  await storeSource(res, source, { ...input, fileName }, input.documentId ? null : await identifyPdf(source));
}));

/** Adds a paper from its DOI or arXiv link: citation, abstract, and any retraction. */
researchRouter.post("/documents/doi", canWrite, uploadRateLimiter, route(async (req, res) => {
  const { doi } = parse(z.object({ doi: text(300).min(5, "Paste a DOI or arXiv link.") }).strict(), req.body);
  const work = await findWork(doi);
  if (!work?.title) throw new AppError(404, "DOI_NOT_FOUND", "No paper is registered under that DOI. Check it, or add the PDF instead.");
  const scope = scopeOf(res);
  const saved = await addReference(scope, work);
  const flag = await withTransaction((client) => applyRegistry(client, scope.workspaceId, saved.documentId, work));
  void syncSemanticIndex(scope.workspaceId);
  res.status(201).json({ source: { ...saved, flag, doi: work.doi, hasAbstract: Boolean(work.abstract) } });
}));

const MAX_IMPORT = 500;
const MAX_LOOKUPS = 120;

/** A reference manager's export (BibTeX or RIS), or a list of DOIs. */
researchRouter.post("/documents/import", canWrite, uploadRateLimiter, route(async (req, res) => {
  const { references: content } = parse(z.object({ references: z.string().min(5, "Choose a file or paste references.") }).strict(), req.body);
  const found = parseReferences(content);
  if (!found.length) throw new AppError(422, "NO_REFERENCES", "No references were found. Export as BibTeX (.bib) or RIS (.ris), or paste DOIs.");
  if (found.length > MAX_IMPORT) throw new AppError(413, "TOO_MANY_REFERENCES", `That’s ${found.length} references. Import up to ${MAX_IMPORT} at a time.`);
  // Bare DOIs need looking up before they mean anything; full entries are checked afterwards.
  const bare = found.filter((item) => !item.title && item.doi);
  if (bare.length > MAX_LOOKUPS) throw new AppError(413, "TOO_MANY_LOOKUPS", `Paste up to ${MAX_LOOKUPS} DOIs at a time, or export them as BibTeX for more.`);
  const looked = new Map<string, Reference>(); const answered = new Set<string>();
  if (bare.length) for await (const works of findWorks(bare.map((item) => item.doi!))) for (const [doi, work] of works) { answered.add(doi); if (work?.title) looked.set(doi, work); }
  const ready = found.flatMap((item) => item.title ? [item] : looked.get(item.doi ?? "") ?? []);
  if (!ready.length && bare.some((item) => !answered.has(item.doi!))) throw new AppError(503, "REGISTRY_UNAVAILABLE", "The paper registry isn’t answering right now. Try again in a minute.");
  const scope = scopeOf(res);
  const result = await importReferences(scope, ready);
  void syncSemanticIndex(scope.workspaceId);
  checkSoon(scope.workspaceId);
  res.status(201).json({ ...result, unreadable: found.length - ready.length });
}));

/** After a reference check: what in this workspace is touched by the papers it found. */
researchRouter.post("/documents/resting-on", route(async (req, res) => {
  const { dois } = parse(z.object({ dois: z.array(z.string().max(300)).min(1).max(1_500) }).strict(), req.body);
  res.json({ papers: await restingOn(scopeOf(res).workspaceId, dois.map((doi) => doi.toLowerCase())) });
}));

researchRouter.get("/bibliography", route(async (req, res) => {
  const { format, finding } = parse(z.object({ format: z.enum(["bib", "ris"]).default("bib"), finding: uuid.optional() }), req.query);
  const references = await listReferences(scopeOf(res).workspaceId, finding);
  res.setHeader("Content-Type", format === "bib" ? "application/x-bibtex; charset=utf-8" : "application/x-research-info-systems; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="labtrace-references.${format}"`);
  res.end(format === "bib" ? toBibtex(references) : toRis(references));
}));

researchRouter.post("/documents/text", canWrite, uploadRateLimiter, route(async (req, res) => {
  const input = parse(z.object({
    title: text(240).min(2), content: z.string().trim().min(10, "Write at least a sentence."), documentType: documentType.default("lab_note"), documentId: uuid.optional()
  }).strict(), req.body);
  await storeSource(res, prepareText(input.title, input.content), { ...input, fileName: `${input.title.replace(/[/\\:]/g, "_").slice(0, 200)}.txt` });
}));

researchRouter.get("/documents", route(async (_req, res) => { res.json(await listDocuments(scopeOf(res).workspaceId)); }));

researchRouter.get("/documents/:id", route(async (req, res) => {
  const { version } = parse(z.object({ version: z.coerce.number().int().positive().optional() }), req.query);
  res.json(await getDocument(scopeOf(res).workspaceId, uuidParam(req, "id", "That source"), version));
}));

researchRouter.patch("/documents/:id", canWrite, route(async (req, res) => {
  const { title, doi, confirmed } = parse(z.object({ title: text(240).min(2).optional(), doi: text(300).min(5).optional(), confirmed: z.boolean().default(false) }).strict(), req.body);
  const id = uuidParam(req, "id", "That source");
  if (title) await renameDocument(scopeOf(res), id, title);
  if (!doi) { res.json({ status: "updated" }); return; }
  const work = await findWork(doi);
  if (!work) throw new AppError(404, "DOI_NOT_FOUND", "No paper is registered under that DOI.");
  res.json({ status: "updated", flag: await identifySource(scopeOf(res), id, work, confirmed), registeredTitle: work.title });
}));

/** “I know about the retraction, keep it.” Findings that rely on it still need their own review. */
researchRouter.post("/documents/:id/acknowledge", canWrite, route(async (req, res) => {
  await acknowledgeFlag(scopeOf(res), uuidParam(req, "id", "That source"));
  res.json({ status: "acknowledged" });
}));

researchRouter.delete("/documents/:id", canWrite, route(async (req, res) => {
  await deleteDocument(scopeOf(res), uuidParam(req, "id", "That source"));
  res.json({ status: "deleted" });
}));

researchRouter.get("/originals/:versionId", route(async (req, res) => {
  const original = await getOriginal(scopeOf(res).workspaceId, uuidParam(req, "versionId", "The original file"));
  res.setHeader("Content-Type", original.mimeType === "text/plain" ? "text/plain; charset=utf-8" : original.mimeType);
  res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(original.fileName)}`);
  res.setHeader("Cache-Control", "private, max-age=3600, immutable");
  res.end(original.content);
}));

/** Restoring a backup sends its originals one at a time, after the records. */
researchRouter.post("/originals/:versionId", canWrite, receivePdf, route(async (req, res) => {
  if (!req.file) throw new AppError(400, "FILE_REQUIRED", "Choose the original file.");
  await restoreOriginal(scopeOf(res), uuidParam(req, "versionId", "That source"), req.file.buffer);
  res.status(201).json({ status: "restored" });
}));

// Experiments -------------------------------------------------------------------

const experimentSchema = z.object({
  id: uuid.optional(),
  title: text(240).min(3, "Give the experiment a title."),
  hypothesis: text(5_000).nullish(),
  methodSummary: text(10_000).nullish(),
  learnings: text(10_000).nullish(),
  outcomeStatus: z.enum(["succeeded", "failed", "inconclusive", "not_run"]),
  metrics: z.record(z.string().max(120), z.unknown()).optional(),
  environment: z.record(z.string().max(120), z.unknown()).optional(),
  tags: z.array(text(40).min(1)).max(12).optional(),
  parentExperimentId: uuid.nullish(),
  isSynthetic: z.boolean().optional()
}).strict();

researchRouter.get("/experiments", route(async (_req, res) => { res.json({ experiments: await listExperiments(scopeOf(res).workspaceId) }); }));

researchRouter.post("/experiments", canWrite, route(async (req, res) => {
  res.status(201).json({ experiment: await createExperiment(scopeOf(res), parse(experimentSchema, req.body)) });
}));

/** Run before starting work: has something like this been tried here already? */
researchRouter.post("/experiments/preflight", route(async (req, res) => {
  const draft = parse(z.object({ title: text(240).default(""), hypothesis: text(5_000).default(""), excludeId: uuid.optional() }).strict(), req.body);
  const { workspaceId } = scopeOf(res);
  if (`${draft.title} ${draft.hypothesis}`.trim().length < 6) { res.json({ verdict: "new", attempts: [], reading: [] }); return; }
  const [prior, reading] = await Promise.all([
    findPriorAttempts(workspaceId, draft),
    searchEvidence(workspaceId, `${draft.title} ${draft.hypothesis}`, 3, { kinds: ["uploaded_pdf", "text_source"] })
  ]);
  res.json({ ...prior, reading: reading.filter((item) => item.relevance >= 0.3).map(({ documentId, title, page, version, text: body }) => ({ documentId, title, page, version, snippet: body.slice(0, 200) })) });
}));

researchRouter.get("/experiments/:id", route(async (req, res) => { res.json(await getExperiment(scopeOf(res).workspaceId, uuidParam(req, "id", "That experiment"))); }));

researchRouter.patch("/experiments/:id", canWrite, route(async (req, res) => {
  const { revision, ...input } = parse(experimentSchema.omit({ id: true }).partial().extend({ revision: z.number().int().positive().optional() }), req.body);
  res.json({ status: "updated", ...await updateExperiment(scopeOf(res), uuidParam(req, "id", "That experiment"), input, revision) });
}));

researchRouter.delete("/experiments/:id", canWrite, route(async (req, res) => {
  await deleteExperiment(scopeOf(res), uuidParam(req, "id", "That experiment"));
  res.json({ status: "deleted" });
}));

// Findings ------------------------------------------------------------------------

const findingStatus = z.enum(["supported", "contradicted", "inconclusive", "unknown"]);
const evidenceLinks = z.array(z.object({ sourceId: uuid, role: z.enum(["supports", "contradicts", "context"]), note: text(1_000).optional() }).strict()).max(30);
const statement = text(5_000).min(10, "Write the finding as a full sentence.");

researchRouter.get("/findings", route(async (_req, res) => { res.json({ findings: await listFindings(scopeOf(res).workspaceId) }); }));

researchRouter.post("/findings", canWrite, route(async (req, res) => {
  const input = parse(z.object({
    id: uuid.optional(), statement, status: findingStatus, evidence: evidenceLinks.min(1, "Link at least one piece of evidence."),
    sourceKind: z.enum(["paper", "experiment", "researcher_note", "system_synthesis"]).default("researcher_note")
  }).strict(), req.body);
  res.status(201).json({ finding: await createFinding(scopeOf(res), input) });
}));

researchRouter.get("/findings/:id", route(async (req, res) => { res.json(await getFinding(scopeOf(res).workspaceId, uuidParam(req, "id", "That finding"))); }));

/** The finding with its evidence and citations, for people without an account. */
researchRouter.get("/findings/:id/report", route(async (req, res) => {
  const finding = await getFinding(scopeOf(res).workspaceId, uuidParam(req, "id", "That finding"));
  res.setHeader("Content-Disposition", "attachment; filename=\"finding.md\"");
  res.type("text/markdown; charset=utf-8").send(findingReport(finding, principalOf(res).workspaceName));
}));

researchRouter.post("/findings/:id/review", canWrite, route(async (req, res) => {
  const input = parse(z.object({ status: findingStatus.optional(), statement: statement.optional(), reason: text(1_000).optional(), revision: z.number().int().positive().optional(), readAt: z.string().datetime().optional() }).strict(), req.body);
  await reviewFinding(scopeOf(res), uuidParam(req, "id", "That finding"), input);
  res.json({ status: "reviewed" });
}));

researchRouter.post("/findings/:id/evidence", canWrite, route(async (req, res) => {
  const { evidence } = parse(z.object({ evidence: evidenceLinks.min(1) }).strict(), req.body);
  await addFindingEvidence(scopeOf(res), uuidParam(req, "id", "That finding"), evidence);
  res.status(201).json({ status: "added" });
}));

researchRouter.delete("/findings/:id/evidence/:sourceId", canWrite, route(async (req, res) => {
  await removeFindingEvidence(scopeOf(res), uuidParam(req, "id", "That finding"), uuidParam(req, "sourceId", "That piece of evidence"));
  res.json({ status: "removed" });
}));

researchRouter.delete("/findings/:id", canWrite, route(async (req, res) => {
  await deleteFinding(scopeOf(res), uuidParam(req, "id", "That finding"));
  res.json({ status: "deleted" });
}));

researchRouter.get("/conflicts", route(async (_req, res) => { res.json({ conflicts: await findConflicts(scopeOf(res).workspaceId) }); }));

researchRouter.post("/conflicts/dismiss", canWrite, route(async (req, res) => {
  const { left, right } = parse(z.object({ left: uuid, right: uuid }).strict(), req.body);
  await dismissConflict(scopeOf(res), left, right);
  res.json({ status: "dismissed" });
}));

// Map -------------------------------------------------------------------------------

researchRouter.get("/graph", route(async (_req, res) => { res.json(await getMap(scopeOf(res).workspaceId)); }));

researchRouter.post("/entities", canWrite, route(async (req, res) => {
  const input = parse(z.object({
    entityType: z.enum(["question", "hypothesis", "method", "dataset", "model", "metric", "researcher", "code_version"]), name: text(240).min(2)
  }).strict(), req.body);
  res.status(201).json({ entity: await createEntity(scopeOf(res), input) });
}));

researchRouter.delete("/entities/:id", canWrite, route(async (req, res) => {
  await deleteEntity(scopeOf(res), uuidParam(req, "id", "That item"));
  res.json({ status: "deleted" });
}));

researchRouter.post("/relationships", canWrite, route(async (req, res) => {
  const input = parse(z.object({
    sourceEntityId: uuid, targetEntityId: uuid, relationType: text(80).min(2), evidenceChunkId: uuid.optional(), confidence: z.number().min(0).max(1).optional()
  }).strict(), req.body);
  if (input.sourceEntityId === input.targetEntityId) throw new AppError(400, "VALIDATION_ERROR", "Connect two different items.");
  res.status(201).json({ relationship: await createRelation(scopeOf(res), input) });
}));

// Activity and export -------------------------------------------------------------------

researchRouter.get("/activity", route(async (req, res) => {
  const { before } = parse(z.object({ before: z.coerce.number().int().positive().optional() }), req.query);
  res.json({ activity: await listActivity(scopeOf(res).workspaceId, 50, before) });
}));

researchRouter.get("/activity/verify", route(async (_req, res) => { res.json(await verifyActivity(scopeOf(res).workspaceId)); }));

researchRouter.get("/export", uploadRateLimiter, route(async (_req, res) => {
  if (principalOf(res).role === "viewer") throw new AppError(403, "INSUFFICIENT_ROLE", "Your role in this workspace is view-only.");
  const scope = scopeOf(res);
  const { head, tables, files } = await readBackup(scope);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="labtrace-export-${new Date().toISOString().slice(0, 10)}.json"`);
  // Written piece by piece and only as fast as it is received, to keep memory small.
  const write = async (part: string) => { if (res.destroyed) return; if (!res.write(part)) await Promise.race([once(res, "drain"), once(res, "close")]); };
  try {
    await write(`${JSON.stringify(head).slice(0, -1)}`);
    for (const { key, json } of tables) await write(`,\n"${key}":${json}`);
    await write(`,\n"files":[`);
    let first = true;
    for (const version of files) {
      if (res.destroyed) return;
      const base64 = await readBackupFile(scope.workspaceId, version);
      if (base64 === null) continue;
      await write(`${first ? "" : ","}\n${JSON.stringify({ version, base64 })}`);
      first = false;
    }
    res.end("]}\n");
  } catch (error) {
    // Cut the download off, so half a backup can't pass for a whole one.
    if (!res.headersSent) throw error;
    res.destroy();
  }
}));

// Asking ----------------------------------------------------------------------------------

researchRouter.get("/answers", route(async (_req, res) => { res.json({ answers: await listAnswers(scopeOf(res).workspaceId) }); }));
researchRouter.get("/answers/:id", route(async (req, res) => { res.json(await getAnswer(scopeOf(res).workspaceId, uuidParam(req, "id", "That answer"))); }));
researchRouter.delete("/answers/:id", canWrite, route(async (req, res) => {
  await deleteAnswer(scopeOf(res), uuidParam(req, "id", "That answer"));
  res.json({ status: "deleted" });
}));

/**
 * Answers a question from the workspace's own evidence. Replies with JSON when
 * the answer is quoted directly, or a Server-Sent Events stream when AI writes it.
 */
researchRouter.post("/ask", inferenceRateLimiter, route(async (req, res) => {
  const { question, topK } = parse(z.object({ question: text(2_000).min(5, "Ask a full question."), topK: z.number().int().min(1).max(10).default(6) }).strict(), req.body);
  const scope = scopeOf(res);
  const { evidence, discarded, retrievalMs } = await retrieve(scope.workspaceId, question, topK);
  const references = buildCitationReferences(evidence);
  const shared = { question, evidence: references, discarded, retrievalMs: Math.round(retrievalMs) };

  const quoteSources = async (notice?: string) => {
    const points = extractPoints(question, references, evidence);
    if (!points.length) {
      return { ...shared, status: "no_evidence" as const, answer: "Nothing in this workspace answers that yet.", points: [] };
    }
    const answer = points.map((point) => `“${point.quote}” [${point.label}]`).join("\n\n");
    const used = references.filter((reference) => points.some((point) => point.label === reference.label));
    const saved = await saveAnswer(scope, { question, answer, mode: "extractive", model: null, evidence: used, grounding: null });
    return { ...shared, status: "answered" as const, mode: "extractive" as const, answer, points, evidence: used, ...saved, ...(notice ? { notice } : {}) };
  };

  if (!references.length || !hasMossCredentials()) { res.json(await quoteSources()); return; }

  const startedAt = performance.now();
  let stream: Awaited<ReturnType<typeof streamAnswer>>;
  try {
    stream = await streamAnswer(question, evidence);
  } catch (error) {
    console.error(JSON.stringify({ level: "error", event: "moss.answer_failed", requestId: res.locals.requestId, message: error instanceof Error ? error.message.slice(0, 200) : "unknown" }));
    res.json(await quoteSources("AI writing is unavailable right now, so here is what your sources say word for word."));
    return;
  }

  res.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  const send = (event: string, payload: unknown) => { if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`); };
  res.on("close", () => { if (!res.writableEnded) stream.controller.abort(); });
  try {
    send("meta", { ...shared, model: env.MOSS_MODEL });
    let answer = "";
    for await (const event of stream) {
      if (event.type === "response.output_text.delta" && "delta" in event && typeof event.delta === "string") {
        answer += event.delta;
        send("delta", { text: event.delta });
      }
    }
    if (res.destroyed) return;
    if (!answer.trim()) throw new Error("empty answer");
    const grounding = checkGrounding(answer, references, evidence);
    const saved = await saveAnswer(scope, { question, answer, mode: "ai", model: env.MOSS_MODEL, evidence: references, grounding });
    send("complete", {
      ...shared, ...saved, status: "answered", mode: "ai", model: env.MOSS_MODEL, answer, grounding, generationMs: Math.round(performance.now() - startedAt),
      cited: extractKnownCitations(answer, references).map((item) => item.label), unknownLabels: unknownCitationLabels(answer, references)
    });
  } catch {
    // Headers are gone, so failures have to travel inside the stream.
    if (!res.destroyed) send("error", { message: "The answer stopped before it could be checked. Please ask again." });
  } finally {
    res.end();
  }
}));

