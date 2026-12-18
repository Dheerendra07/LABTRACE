import { createHash } from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import { env, hasMossCredentials } from "../config/env";
import { checkDatabase, databaseConfigured } from "../db/pool";
import { createExperiment, createFinding, createResearchEntity, createResearchRelation, deletePdfSource, getPdfChunksForMossSync, getPdfSourceStorageInfo, getResearchGraph, listExperiments, listFindings, listPdfSources, persistPdfSource, recordMossSyncResult, verifyRetrievedEvidence } from "../db/research-repository";
import { requireResearcherRole, requireSession, type LabtracePrincipal } from "../middleware/auth";
import { inferenceRateLimiter, uploadRateLimiter } from "../middleware/rate-limit";
import {
  addResearchDocuments,
  createResearchIndex,
  generateResearchAnswer,
  retrieveResearchEvidence,
  streamResearchAnswer,
  type ResearchDocumentInput
} from "../services/moss";
import {
  persistOriginalPdf,
  preparePdf,
  readOriginalPdf,
  removeOriginalPdf
} from "../services/pdf-ingestion";
import { getPrivateStorageMode } from "../services/private-object-storage";
import { buildCitationReferences, extractKnownCitations, unknownCitationLabels } from "../research/evidence";

function getAuditActorId(principal: LabtracePrincipal): string | undefined {
  // The non-production legacy bearer principal is synthetic, not a persisted user.
  return principal.bootstrap ? undefined : principal.userId;
}

export const researchRouter = Router();

const pdfUploadHandler = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    const looksLikePdf = file.mimetype === "application/pdf" || file.originalname.toLowerCase().endsWith(".pdf");
    if (!looksLikePdf) {
      callback(new Error("Only PDF files are accepted."));
      return;
    }
    callback(null, true);
  }
}).single("file");

function receivePdf(req: Request, res: Response, next: NextFunction): void {
  pdfUploadHandler(req, res, (error: unknown) => {
    if (error) {
      const isSizeError = error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE";
      res.status(isSizeError ? 413 : 400).json({
        error: {
          code: isSizeError ? "PDF_TOO_LARGE" : "INVALID_PDF_UPLOAD",
          message: isSizeError ? "PDF files are limited to 15 MB." : "Upload one valid PDF using the file field."
        }
      });
      return;
    }
    next();
  });
}


const metadataSchema = z.record(z.string(), z.string().max(200));
const documentSchema = z.object({
  id: z.string().min(1).max(128),
  text: z.string().min(1).max(15_000),
  metadata: metadataSchema.default({})
}).strict();

const documentsSchema = z.object({
  documents: z.array(documentSchema).min(1).max(100)
}).strict();

const querySchema = z.object({
  question: z.string().trim().min(5).max(2_000),
  topK: z.number().int().min(1).max(10).default(6)
}).strict();

function validationError(res: Response, message: string): void {
  res.status(400).json({ error: { code: "VALIDATION_ERROR", message } });
}

function handleError(res: Response, error: unknown): void {
  const message = error instanceof Error ? error.message : "Unknown provider error";
  const isUnavailable = /not configured|not set|no default workspace|database/i.test(message);
  const status = isUnavailable ? 503 : 502;
  res.status(status).json({
    error: {
      code: status === 503 ? "DEPENDENCY_NOT_CONFIGURED" : "UPSTREAM_PROVIDER_ERROR",
      message: status === 503 ? message : "An upstream research service failed. Check server logs."
    }
  });
}

researchRouter.get("/status", async (_req, res) => {
  const databaseConnected = await checkDatabase();
  res.json({
    service: "labtrace-research",
    mossConfigured: hasMossCredentials(),
    indexName: env.MOSS_INDEX_NAME,
    model: env.MOSS_MODEL,
    bootstrapAuthConfigured: Boolean(env.LABTRACE_ADMIN_TOKEN && env.LABTRACE_ADMIN_TOKEN.length >= 32),
    originalFileStorage: getPrivateStorageMode(),
    databaseConfigured,
    databaseConnected
  });
});

researchRouter.post("/index", requireSession, requireResearcherRole, async (req, res) => {
  const parsed = documentsSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues[0]?.message ?? "Invalid documents.");

  try {
    await createResearchIndex(parsed.data.documents as ResearchDocumentInput[]);
    res.status(201).json({
      status: "created",
      index: env.MOSS_INDEX_NAME,
      documentsAccepted: parsed.data.documents.length
    });
  } catch (error) {
    handleError(res, error);
  }
});

researchRouter.post("/documents", requireSession, requireResearcherRole, async (req, res) => {
  const parsed = documentsSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues[0]?.message ?? "Invalid documents.");

  try {
    await addResearchDocuments(parsed.data.documents as ResearchDocumentInput[]);
    res.status(202).json({
      status: "accepted",
      index: env.MOSS_INDEX_NAME,
      documentsAccepted: parsed.data.documents.length
    });
  } catch (error) {
    handleError(res, error);
  }
});

researchRouter.post("/query", requireSession, inferenceRateLimiter, async (req, res) => {
  const parsed = querySchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues[0]?.message ?? "Invalid query.");

  try {
    const retrieval = await retrieveResearchEvidence(parsed.data.question, parsed.data.topK);
    if (retrieval.documents.length === 0) {
      res.json({
        status: "insufficient_evidence",
        answer: "I could not retrieve supporting research evidence for this question.",
        citations: [],
        retrievalSources: retrieval.sources,
        retrievalMs: retrieval.retrievalMs
      });
      return;
    }

    const verifiedDocuments = await verifyRetrievedEvidence(retrieval.documents);
    if (verifiedDocuments.length === 0) {
      res.json({
        status: "insufficient_evidence",
        answer: "Search returned passages, but none could be verified against registered sources or explicitly labelled synthetic demo records.",
        citations: [],
        retrievedEvidence: [],
        retrievalSources: retrieval.sources,
        unverifiedResultsDiscarded: retrieval.documents.length,
        retrievalMs: retrieval.retrievalMs
      });
      return;
    }

    if (!hasMossCredentials()) {
      const references = buildCitationReferences(verifiedDocuments);
      res.json({
        status: "retrieval_only",
        answer: "Relevant research records were retrieved and their provenance was verified. Configure Moss project credentials on the server to generate an AI synthesis.",
        citations: [],
        citationValidation: {
          unknownLabels: [],
          warning: "This is a retrieval-only result. No AI-generated answer was produced."
        },
        retrievedEvidence: references,
        retrievalSources: retrieval.sources,
        unverifiedResultsDiscarded: retrieval.documents.length - verifiedDocuments.length,
        retrievalMs: retrieval.retrievalMs,
        model: null
      });
      return;
    }

    const generated = await generateResearchAnswer(parsed.data.question, verifiedDocuments);
    const references = buildCitationReferences(verifiedDocuments);
    const citations = extractKnownCitations(generated.answer, references);
    const unknownLabels = unknownCitationLabels(generated.answer, references);

    res.json({
      status: "completed",
      answer: generated.answer,
      citations,
      citationValidation: {
        unknownLabels,
        warning: citations.length === 0
          ? "The model did not return a recognized source label; inspect the retrieved evidence before relying on the answer."
          : null
      },
      retrievedEvidence: references,
      retrievalSources: retrieval.sources,
      unverifiedResultsDiscarded: retrieval.documents.length - verifiedDocuments.length,
      retrievalMs: retrieval.retrievalMs,
      model: generated.model,
      requestId: generated.requestId ?? null
    });
  } catch (error) {
    handleError(res, error);
  }
});

async function ingestPdf(req: Request, res: Response, mode: "create" | "add"): Promise<void> {
  if (!req.file) {
    res.status(400).json({ error: { code: "PDF_REQUIRED", message: "Attach one PDF using the file field." } });
    return;
  }
  const principal = res.locals.labtracePrincipal as LabtracePrincipal;
  const actorUserId = getAuditActorId(principal);

  const requestedDocumentId = typeof req.body?.documentId === "string" && req.body.documentId.trim()
    ? req.body.documentId.trim()
    : undefined;
  if (requestedDocumentId) {
    const parsedId = z.string().uuid().safeParse(requestedDocumentId);
    if (!parsedId.success) {
      res.status(400).json({ error: { code: "INVALID_DOCUMENT_ID", message: "documentId must be a valid UUID." } });
      return;
    }
    if (mode === "create") {
      res.status(400).json({ error: { code: "VERSION_REQUIRES_EXISTING_INDEX", message: "Select 'Add to existing index' to create a new version of an existing document." } });
      return;
    }
  }

  if (!databaseConfigured) {
    res.status(503).json({ error: { code: "DATABASE_NOT_CONFIGURED", message: "Configure DATABASE_URL and run npm run db:migrate before PDF ingestion." } });
    return;
  }

  let prepared: Awaited<ReturnType<typeof preparePdf>>;
  try {
    prepared = await preparePdf(req.file.buffer, req.file.originalname);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to parse PDF.";
    res.status(422).json({ error: { code: "PDF_PARSE_FAILED", message } });
    return;
  }

  let persisted: Awaited<ReturnType<typeof persistPdfSource>> | undefined;
  let storageKey: string | undefined;
  try {
    storageKey = await persistOriginalPdf(principal.workspaceId, prepared.sourceKey, req.file.buffer);
    try {
      persisted = await persistPdfSource(
        prepared,
        req.file.originalname,
        req.file.buffer.length,
        requestedDocumentId,
        actorUserId,
        principal.workspaceId,
        storageKey
      );
    } catch (error) {
      if (storageKey) await removeOriginalPdf(storageKey).catch(() => undefined);
      throw error;
    }

    let mossSync: "synced" | "not_configured" | "failed" = "not_configured";
    if (hasMossCredentials()) {
      try {
        if (mode === "create") await createResearchIndex(prepared.documents);
        else await addResearchDocuments(prepared.documents);
        mossSync = "synced";
      } catch (error) {
        mossSync = "failed";
        console.error(JSON.stringify({
          level: "error",
          event: "research.moss_index_sync_failed",
          requestId: String(res.locals.requestId ?? "unknown"),
          sourceKey: prepared.sourceKey,
          errorName: error instanceof Error ? error.name : "UnknownError"
        }));
      }
      try {
        await recordMossSyncResult({
          versionId: persisted.versionId,
          workspaceId: principal.workspaceId,
          status: mossSync === "synced" ? "synced" : "failed",
          ...(mossSync === "failed" ? { errorCode: "MOSS_INDEX_SYNC_FAILED" } : {}),
          actorUserId
        });
      } catch (error) {
        console.error(JSON.stringify({
          level: "error",
          event: "research.moss_sync_state_write_failed",
          requestId: String(res.locals.requestId ?? "unknown"),
          versionId: persisted.versionId,
          errorName: error instanceof Error ? error.name : "UnknownError"
        }));
      }
    }

    res.status(mode === "create" ? 201 : 202).json({
      status: mossSync === "synced" ? (mode === "create" ? "indexed" : "accepted") : "stored",
      mossSync,
      canonicalStore: "postgresql_and_private_object_storage",
      index: mossSync === "synced" ? env.MOSS_INDEX_NAME : null,
      source: {
        id: persisted.documentId,
        sourceKey: persisted.sourceKey,
        versionId: persisted.versionId,
        version: persisted.versionNumber,
        title: prepared.title,
        fileName: req.file.originalname,
        sha256: prepared.sha256,
        pageCount: prepared.pageCount,
        indexedPageCount: prepared.indexedPageCount,
        chunksIndexed: prepared.documents.length,
        downloadPath: `/api/v1/research/source/${prepared.sourceKey}`
      }
    });
  } catch (error) {
    handleError(res, error);
  }
}

researchRouter.post("/index/pdf", requireSession, requireResearcherRole, uploadRateLimiter, receivePdf, (req, res) => {
  void ingestPdf(req, res, "create");
});

researchRouter.post("/documents/pdf", requireSession, requireResearcherRole, uploadRateLimiter, receivePdf, (req, res) => {
  void ingestPdf(req, res, "add");
});

researchRouter.get("/source/:sourceKey", requireSession, async (req, res) => {
  const sourceKey = req.params.sourceKey;
  if (typeof sourceKey !== "string" || !/^[0-9a-f-]{36}$/i.test(sourceKey)) {
    res.status(404).json({ error: { code: "SOURCE_NOT_FOUND", message: "Original PDF was not found in the active workspace." } });
    return;
  }
  const principal = res.locals.labtracePrincipal as LabtracePrincipal;
  try {
    const source = await getPdfSourceStorageInfo(sourceKey, principal.workspaceId);
    if (!source) {
      res.status(404).json({ error: { code: "SOURCE_NOT_FOUND", message: "Original PDF was not found in the active workspace." } });
      return;
    }
    const buffer = await readOriginalPdf(source.storageKey);
    const digest = createHash("sha256").update(buffer).digest("hex");
    if (buffer.byteLength !== source.byteSize || digest !== source.sha256) {
      res.status(500).json({ error: { code: "SOURCE_INTEGRITY_CHECK_FAILED", message: "The stored original failed its integrity check." } });
      return;
    }
    res.type("application/pdf");
    res.setHeader("Content-Disposition", "inline");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(buffer);
  } catch (error) {
    const missing = error instanceof Error && error.message === "Original PDF object was not found.";
    res.status(missing ? 404 : 502).json({
      error: {
        code: missing ? "SOURCE_NOT_FOUND" : "ORIGINAL_STORAGE_UNAVAILABLE",
        message: missing
          ? "Original PDF was not found in private storage."
          : "Private original-file storage is temporarily unavailable."
      }
    });
  }
});

const experimentSchema = z.object({
  title: z.string().trim().min(3).max(240),
  hypothesis: z.string().max(5000).optional(),
  methodSummary: z.string().max(10000).optional(),
  outcomeStatus: z.enum(["succeeded", "failed", "inconclusive", "not_run"]),
  metrics: z.record(z.string(), z.unknown()).default({}),
  environment: z.record(z.string(), z.unknown()).default({}),
  isSynthetic: z.boolean().default(false)
}).strict();

const entitySchema = z.object({
  entityType: z.enum(["question", "hypothesis", "method", "dataset", "model", "metric", "researcher", "code_version"]),
  name: z.string().trim().min(2).max(240),
  attributes: z.record(z.string(), z.unknown()).default({})
}).strict();

const relationSchema = z.object({
  sourceEntityId: z.string().uuid(),
  targetEntityId: z.string().uuid(),
  relationType: z.string().trim().min(2).max(80),
  evidenceChunkId: z.string().uuid().optional(),
  confidence: z.number().min(0).max(1).optional()
}).strict();

researchRouter.get("/documents", requireSession, async (_req, res) => {
  try {
    res.json({ documents: await listPdfSources() });
  } catch (error) {
    handleError(res, error);
  }
});

researchRouter.post("/documents/:versionId/moss-sync", requireSession, requireResearcherRole, async (req, res) => {
  const versionId = req.params.versionId;
  if (typeof versionId !== "string" || !z.string().uuid().safeParse(versionId).success) {
    res.status(400).json({ error: { code: "INVALID_VERSION_ID", message: "versionId must be a valid UUID." } });
    return;
  }
  if (!hasMossCredentials()) {
    res.status(503).json({ error: { code: "MOSS_NOT_CONFIGURED", message: "Configure Moss server credentials before requesting index synchronization." } });
    return;
  }

  const principal = res.locals.labtracePrincipal as LabtracePrincipal;
  const actorUserId = getAuditActorId(principal);
  try {
    const documents = await getPdfChunksForMossSync(versionId, principal.workspaceId);
    if (!documents.length) {
      res.status(404).json({ error: { code: "SOURCE_VERSION_NOT_FOUND", message: "Source version was not found in the active workspace." } });
      return;
    }
    await createResearchIndex(documents);
    await recordMossSyncResult({
      versionId,
      workspaceId: principal.workspaceId,
      status: "synced",
      actorUserId
    });
    res.json({ status: "synced", versionId, chunksIndexed: documents.length, index: env.MOSS_INDEX_NAME });
  } catch (error) {
    await recordMossSyncResult({
      versionId,
      workspaceId: principal.workspaceId,
      status: "failed",
      errorCode: "MOSS_INDEX_SYNC_FAILED",
      actorUserId
    }).catch(() => undefined);
    handleError(res, error);
  }
});

researchRouter.get("/experiments", requireSession, async (_req, res) => {
  try {
    res.json({ experiments: await listExperiments() });
  } catch (error) {
    handleError(res, error);
  }
});

researchRouter.post("/experiments", requireSession, requireResearcherRole, async (req, res) => {
  const parsed = experimentSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues[0]?.message ?? "Invalid experiment.");
  try {
    const principal = res.locals.labtracePrincipal as LabtracePrincipal;
    const result = await createExperiment(parsed.data, getAuditActorId(principal));
    res.status(201).json({ status: "created", experiment: result });
  } catch (error) {
    handleError(res, error);
  }
});

researchRouter.post("/entities", requireSession, requireResearcherRole, async (req, res) => {
  const parsed = entitySchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues[0]?.message ?? "Invalid research entity.");
  try {
    const principal = res.locals.labtracePrincipal as LabtracePrincipal;
    const result = await createResearchEntity(parsed.data, getAuditActorId(principal));
    res.status(201).json({ status: "created", entity: result });
  } catch (error) {
    handleError(res, error);
  }
});

researchRouter.post("/relationships", requireSession, requireResearcherRole, async (req, res) => {
  const parsed = relationSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues[0]?.message ?? "Invalid relationship.");
  if (parsed.data.sourceEntityId === parsed.data.targetEntityId) {
    return validationError(res, "A research relationship must connect two different entities.");
  }
  try {
    const principal = res.locals.labtracePrincipal as LabtracePrincipal;
    const result = await createResearchRelation(parsed.data, getAuditActorId(principal));
    res.status(201).json({ status: "created", relationship: result });
  } catch (error) {
    handleError(res, error);
  }
});

researchRouter.get("/graph", requireSession, async (_req, res) => {
  try {
    res.json(await getResearchGraph());
  } catch (error) {
    handleError(res, error);
  }
});

const findingSchema = z.object({
  statement: z.string().trim().min(10).max(5000),
  status: z.enum(["supported", "contradicted", "inconclusive", "unknown"]),
  sourceKind: z.enum(["paper", "experiment", "researcher_note", "system_synthesis"]),
  evidence: z.array(z.object({
    chunkId: z.string().uuid(),
    evidenceRole: z.enum(["supports", "contradicts", "context"]),
    note: z.string().max(1000).optional()
  }).strict()).min(1).max(30)
}).strict();

researchRouter.get("/findings", requireSession, async (_req, res) => {
  try {
    res.json({ findings: await listFindings() });
  } catch (error) {
    handleError(res, error);
  }
});

researchRouter.post("/findings", requireSession, requireResearcherRole, async (req, res) => {
  const parsed = findingSchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues[0]?.message ?? "Invalid finding.");
  try {
    const principal = res.locals.labtracePrincipal as LabtracePrincipal;
    const result = await createFinding(parsed.data, getAuditActorId(principal));
    res.status(201).json({ status: "created", finding: result });
  } catch (error) {
    handleError(res, error);
  }
});

researchRouter.post("/query/stream", requireSession, inferenceRateLimiter, async (req, res) => {
  const parsed = querySchema.safeParse(req.body);
  if (!parsed.success) return validationError(res, parsed.error.issues[0]?.message ?? "Invalid query.");

  let clientDisconnected = false;

  try {
    const retrieval = await retrieveResearchEvidence(parsed.data.question, parsed.data.topK);
    if (retrieval.documents.length === 0) {
      res.json({
        status: "insufficient_evidence",
        answer: "I could not retrieve supporting research evidence for this question.",
        citations: [],
        retrievalSources: retrieval.sources,
        retrievalMs: retrieval.retrievalMs
      });
      return;
    }

    const verifiedDocuments = await verifyRetrievedEvidence(retrieval.documents);
    if (verifiedDocuments.length === 0) {
      res.json({
        status: "insufficient_evidence",
        answer: "Search returned passages, but none could be verified against registered sources or explicitly labelled synthetic demo records.",
        citations: [],
        retrievedEvidence: [],
        retrievalSources: retrieval.sources,
        unverifiedResultsDiscarded: retrieval.documents.length,
        retrievalMs: retrieval.retrievalMs
      });
      return;
    }

    const references = buildCitationReferences(verifiedDocuments);
    if (!hasMossCredentials()) {
      res.json({
        status: "retrieval_only",
        answer: "Relevant research records were retrieved and their provenance was verified. Configure Moss project credentials on the server to generate an AI synthesis.",
        citations: [],
        citationValidation: {
          unknownLabels: [],
          warning: "This is a retrieval-only result. No AI-generated answer was produced."
        },
        retrievedEvidence: references,
        retrievalSources: retrieval.sources,
        unverifiedResultsDiscarded: retrieval.documents.length - verifiedDocuments.length,
        retrievalMs: retrieval.retrievalMs,
        model: null
      });
      return;
    }

    const generationStarted = performance.now();
    const generation = await streamResearchAnswer(parsed.data.question, verifiedDocuments);

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const sendEvent = (event: string, payload: unknown): void => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      }
    };

    sendEvent("meta", {
      model: generation.model,
      retrievalMs: retrieval.retrievalMs,
      retrievalSources: retrieval.sources,
      retrievedEvidence: references,
      unverifiedResultsDiscarded: retrieval.documents.length - verifiedDocuments.length
    });

    let streamedText = "";
    let firstTokenMs: number | null = null;

    res.on("close", () => {
      if (!res.writableEnded) {
        clientDisconnected = true;
        generation.stream.controller.abort();
      }
    });

    for await (const event of generation.stream) {
      if (event.type === "response.output_text.delta" && "delta" in event && typeof event.delta === "string") {
        if (firstTokenMs === null) firstTokenMs = performance.now() - generationStarted;
        streamedText += event.delta;
        sendEvent("delta", { text: event.delta });
      }
      if (clientDisconnected) return;
    }

    if (clientDisconnected || res.destroyed) return;

    const finalResponse = await generation.stream.finalResponse();
    const finalText = finalResponse.output_text ?? streamedText;
    const citations = extractKnownCitations(finalText, references);
    const unknownLabels = unknownCitationLabels(finalText, references);
    const generationMs = performance.now() - generationStarted;

    sendEvent("complete", {
      status: finalResponse.status === "incomplete" ? "incomplete" : "completed",
      answer: finalText,
      citations,
      citationValidation: {
        unknownLabels,
        warning: citations.length === 0
          ? "The model did not return a recognized source label; inspect the retrieved evidence before relying on the answer."
          : null
      },
      retrievedEvidence: references,
      retrievalSources: retrieval.sources,
      unverifiedResultsDiscarded: retrieval.documents.length - verifiedDocuments.length,
      retrievalMs: retrieval.retrievalMs,
      generationMs,
      firstTokenMs,
      model: generation.model,
      requestId: generation.requestId ?? null,
      usage: finalResponse.usage ?? null,
      responseStatus: finalResponse.status
    });
    res.end();
  } catch (error) {
    if (clientDisconnected || res.destroyed) return;
    if (!res.headersSent) {
      handleError(res, error);
      return;
    }
    res.write(`event: error\ndata: ${JSON.stringify({ message: "Moss streaming failed. Check provider status and server logs." })}\n\n`);
    res.end();
  }
});
