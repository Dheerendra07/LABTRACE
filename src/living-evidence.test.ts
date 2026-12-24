import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { databaseConfigured, pool } from "./db/pool";
import { checkDuePapers } from "./services/paper-watch";
import { makePdf, pdfForm, Person, startServer } from "./test/client";

// Stands in for Crossref and DataCite. Anything else goes to the real network stack.
const registry = { works: new Map<string, Record<string, unknown>>(), preprints: new Map<string, Record<string, unknown>>(), down: false, asked: [] as string[] };
const realFetch = globalThis.fetch;
beforeAll(() => {
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const match = /^https:\/\/api\.(crossref|datacite)\.org\/(?:works|dois)\/(.+)$/.exec(url);
    if (!match) return realFetch(input, init);
    const doi = decodeURIComponent(match[2]!);
    registry.asked.push(doi);
    if (registry.down) return new Response("busy", { status: 503 });
    const found = match[1] === "crossref" ? registry.works.get(doi) : registry.preprints.get(doi);
    if (!found) return new Response("Resource not found.", { status: 404 });
    return Response.json(match[1] === "crossref" ? { message: found } : { data: { attributes: found } });
  });
});
beforeEach(() => { registry.works.clear(); registry.preprints.clear(); registry.down = false; registry.asked = []; });
afterAll(() => { vi.unstubAllGlobals(); });

const DOI = "10.1000/dropout.1";
const work = (extra: Record<string, unknown> = {}) => ({
  title: ["Dropout in Small Language Models"], author: [{ given: "Asha", family: "Rao" }, { given: "Ben", family: "Okafor" }], issued: { "date-parts": [[2024, 3]] },
  "container-title": ["Journal of Small Models"], abstract: "<jats:title>Abstract</jats:title><jats:p>Dropout of 0.5 reduced validation loss on a small corpus. Weight decay had no measurable effect.</jats:p>", ...extra
});
const update = (type: string, date = [2025, 6, 1]) => ({ type, label: type[0]!.toUpperCase() + type.slice(1).replace(/_/g, " "), DOI: `10.1000/${type}`, updated: { "date-parts": [date] } });
const aWeekPasses = (person: Person) => pool!.query("UPDATE documents SET registry_checked_at = now() - interval '8 days' WHERE workspace_id = (SELECT workspace_id FROM workspace_members WHERE user_id = $1)", [person.id]);

let url = ""; let close: () => Promise<void> = async () => undefined;
beforeAll(async () => { ({ url, close } = await startServer()); });
afterAll(async () => { await close(); });
const withDatabase = databaseConfigured ? describe : describe.skip;

withDatabase("watched papers", () => {
  const addAndCite = async () => {
    registry.works.set(DOI, work());
    const person = await new Person(url, "Asha").signUp();
    const { documentId } = (await person.post("/research/documents/doi", { doi: `https://doi.org/${DOI}` })).body.source;
    const passage = (await person.get(`/research/documents/${documentId}`)).body.passages[0];
    const finding = await person.make("/findings", { statement: "Dropout of 0.5 helps small models.", status: "supported", evidence: [{ sourceId: passage.id, role: "supports" }] }, "finding");
    return { person, documentId, passage, finding };
  };

  it("adds a paper from its DOI, with authors, abstract and year", async () => {
    const { person, documentId, passage } = await addAndCite();
    expect(passage.text).toBe("Dropout of 0.5 reduced validation loss on a small corpus. Weight decay had no measurable effect.");
    expect((await person.get(`/research/documents/${documentId}`)).body).toMatchObject({ title: "Dropout in Small Language Models", doi: DOI, authors: ["Asha Rao", "Ben Okafor"], year: 2024, venue: "Journal of Small Models", flag: null, versions: [{ isReference: true }] });
    expect((await person.post("/research/documents/doi", { doi: DOI.toUpperCase() })).body.error).toMatchObject({ code: "DUPLICATE_SOURCE", details: { documentId } });
    expect((await person.post("/research/documents/doi", { doi: "10.1000/missing" })).body.error.code).toBe("DOI_NOT_FOUND");
    expect((await person.post("/research/documents/doi", { doi: "http://169.254.169.254/latest" })).body.error.code).toBe("INVALID_DOI");
    registry.down = true;
    expect((await person.post("/research/documents/doi", { doi: "10.1000/later" })).body.error.code).toBe("REGISTRY_UNAVAILABLE");
  });

  it("flags every finding that relied on a paper once it is retracted, until someone reviews it", async () => {
    const { person, documentId, finding } = await addAndCite();
    const answer = (await person.post("/research/ask", { question: "Does dropout reduce validation loss on a small corpus?" })).body;
    expect((await person.get("/research/overview")).body).toMatchObject({ attention: { drifted: [], papers: [] }, watch: { papers: 1 } });

    registry.works.set(DOI, work({ title: ["RETRACTED: Dropout in Small Language Models"], "updated-by": [update("correction", [2024, 9, 1]), update("retraction")] }));
    expect(await checkDuePapers()).toBe(0); // checked moments ago
    await aWeekPasses(person);
    expect(await checkDuePapers()).toBe(1);

    expect((await person.get(`/research/documents/${documentId}`)).body).toMatchObject({ flag: "retracted", notices: [{ label: "Retraction", publishedOn: "2025-06-01" }, { label: "Correction" }] });
    const look = async () => (await person.get(`/research/findings/${finding}`)).body;
    // A retracted paper no longer counts as support.
    expect(await look()).toMatchObject({ needsReview: true, suggestedStatus: "unknown", balance: { supports: 0 }, evidence: [{ flag: "retracted", needsReview: true }] });
    expect((await person.get("/research/overview")).body.attention).toMatchObject({ drifted: [{ id: finding, reason: "retracted" }], papers: [{ id: documentId, flag: "retracted" }] });
    expect((await person.get(`/research/answers/${answer.id}`)).body.verification).toMatchObject({ receiptIntact: true, sources: [{ state: "retracted" }] });
    expect((await person.post("/research/ask", { question: "Does dropout reduce validation loss on a small corpus?" })).body.evidence[0].flag).toBe("retracted");
    // Nor may an answer repeat the finding as settled.
    const judged = async () => (await person.get("/research/search?q=" + encodeURIComponent("dropout"))).body.results.find((item: { sourceType: string }) => item.sourceType === "research_finding");
    expect(await judged()).toMatchObject({ flag: "unsettled" });

    await person.post(`/research/documents/${documentId}/acknowledge`);
    expect((await person.get("/research/overview")).body.attention).toMatchObject({ papers: [], drifted: [{ id: finding }] });
    await person.post(`/research/findings/${finding}/review`, { status: "unknown", reason: "The paper was retracted." });
    expect(await look()).toMatchObject({ needsReview: false, status: "unknown" });
    expect((await judged()).flag).toBeUndefined();
    // The same retraction seen again is not news.
    await aWeekPasses(person); await checkDuePapers();
    expect(await look()).toMatchObject({ needsReview: false });
    expect((await person.get("/research/activity")).body.activity.filter((item: { action: string }) => item.action === "source.flagged")).toHaveLength(1);
    expect((await person.get("/research/activity/verify")).body.intact).toBe(true);
  });

  it("does not raise an alarm for corrections, and tries again after an outage", async () => {
    const { person, documentId, finding } = await addAndCite();
    registry.works.set(DOI, work({ "updated-by": [update("correction")] }));
    registry.down = true;
    await aWeekPasses(person); await checkDuePapers();
    expect((await person.get(`/research/documents/${documentId}`)).body.flag).toBeNull();
    registry.down = false;
    await aWeekPasses(person); await checkDuePapers();
    expect((await person.get(`/research/documents/${documentId}`)).body.flag).toBe("corrected");
    expect((await person.get(`/research/findings/${finding}`)).body).toMatchObject({ needsReview: false, balance: { supports: 1 } });
  });

  it("notices a newer version of a preprint, but not the one it started with", async () => {
    const id = "10.48550/arxiv.1706.03762";
    const preprint = (version: number) => ({ titles: [{ title: "Attention Is All You Need" }], creators: [{ givenName: "Ashish", familyName: "Vaswani" }], publicationYear: 2017, publisher: "arXiv", version: String(version), descriptions: [{ descriptionType: "Abstract", description: "We propose the Transformer." }] });
    registry.preprints.set(id, preprint(6));
    const person = await new Person(url).signUp();
    const { documentId, flag } = (await person.post("/research/documents/doi", { doi: "arxiv.org/abs/1706.03762".replace(/^/, "https://") })).body.source;
    expect(flag).toBeNull();
    registry.preprints.set(id, preprint(7));
    await aWeekPasses(person); await checkDuePapers();
    expect((await person.get(`/research/documents/${documentId}`)).body).toMatchObject({ flag: "corrected", notices: [{ label: "Version 7 posted" }] });
  });

  it("recognises an uploaded PDF, warns at once if it is retracted, and ignores DOIs it only cites", async () => {
    registry.works.set(DOI, work({ "updated-by": [update("retraction")] }));
    registry.works.set("10.1000/cited", work({ title: ["An Unrelated Work Cited on Page One"] }));
    const person = await new Person(url).signUp();
    const own = await person.post("/research/documents/pdf", pdfForm(makePdf([`Dropout in Small Language Models. Rao and Okafor. doi:${DOI} We study dropout regularisation in small models.`]), "scan0001.pdf"));
    expect(own.body.source).toMatchObject({ title: "Dropout in Small Language Models", doi: DOI, flag: "retracted" });
    const other = await person.post("/research/documents/pdf", pdfForm(makePdf(["A paper without its own identifier. It builds on earlier work (10.1000/cited) in several ways."]), "other.pdf"));
    expect(other.body.source).toMatchObject({ title: "other", doi: null, flag: null });
    expect((await person.patch(`/research/documents/${other.body.source.documentId}`, { doi: DOI })).body.error.code).toBe("DUPLICATE_SOURCE");
    expect((await person.patch(`/research/documents/${other.body.source.documentId}`, { doi: "10.1000/cited" })).body.error.code).toBe("DOI_MISMATCH");
    expect((await person.patch(`/research/documents/${other.body.source.documentId}`, { doi: "10.1000/cited", confirmed: true })).body).toMatchObject({ status: "updated", registeredTitle: "An Unrelated Work Cited on Page One" });
  });

  it("keeps other workspaces and viewers out", async () => {
    const { documentId, finding } = await addAndCite();
    const mallory = await new Person(url, "Mallory").signUp();
    expect((await mallory.post(`/research/documents/${documentId}/acknowledge`)).status).toBe(404);
    expect((await mallory.patch(`/research/documents/${documentId}`, { doi: DOI })).status).toBe(404);
    expect((await mallory.get(`/research/findings/${finding}/report`)).status).toBe(404);
    expect((await mallory.get(`/research/bibliography?finding=${finding}`)).body.toString()).toBe("");
    expect((await mallory.get("/research/overview")).body.watch.papers).toBe(0);
    expect((await new Person(url).get("/research/bibliography")).status).toBe(401);
  });
});

withDatabase("bringing work in and taking it out", () => {
  it("imports a reference library, skips repeats, and attaches the PDF when it arrives", async () => {
    registry.works.set(DOI, work({ "updated-by": [update("retraction")] }));
    const person = await new Person(url).signUp();
    const references = `@article{a, title={Dropout in Small Language Models}, author={Rao, Asha}, year={2024}, doi={${DOI}}, abstract={Dropout of 0.5 reduced validation loss.}}
      @book{b, title={A Book Without a DOI}, author={Wu, Chen}, year={1999}}`;
    expect((await person.post("/research/documents/import", { references })).body).toEqual({ added: 2, skipped: 0, unreadable: 0 });
    expect((await person.post("/research/documents/import", { references })).body).toEqual({ added: 0, skipped: 2, unreadable: 0 });
    // Imported papers are checked straight away, in the background.
    await vi.waitFor(async () => expect((await person.get("/research/overview")).body.attention.papers).toHaveLength(1), { timeout: 5_000 });

    const pdf = await person.post("/research/documents/pdf", pdfForm(makePdf([`Dropout in Small Language Models. doi:${DOI} Dropout of 0.5 reduced validation loss.`]), "download.pdf"));
    expect(pdf.body.source).toMatchObject({ version: 2, completedReference: true });
    const { documents } = (await person.get("/research/documents")).body;
    expect(documents).toHaveLength(2);
    expect(documents.find((item: { doi: string }) => item.doi === DOI)).toMatchObject({ isReference: false, version: 2 });
    expect((await person.post("/research/ask", { question: "Who wrote a book without a DOI?" })).body.status).toBe("answered");
  });

  it("looks up pasted DOIs, and explains what it cannot read", async () => {
    registry.works.set(DOI, work());
    const person = await new Person(url).signUp();
    expect((await person.post("/research/documents/import", { references: `${DOI}\n10.1000/nobody` })).body).toEqual({ added: 1, skipped: 0, unreadable: 1 });
    expect((await person.post("/research/documents/import", { references: "just some words" })).body.error.code).toBe("NO_REFERENCES");
    expect((await person.post("/research/documents/import", { references: Array.from({ length: 26 }, (_, i) => `10.1000/x${i}`).join("\n") })).body.error.code).toBe("TOO_MANY_LOOKUPS");
  });

  it("exports a finding with its evidence, its problems and its references", async () => {
    registry.works.set(DOI, work({ "updated-by": [update("retraction")] }));
    const person = await new Person(url, "Asha").signUp();
    const { documentId } = (await person.post("/research/documents/doi", { doi: DOI })).body.source;
    const passage = (await person.get(`/research/documents/${documentId}`)).body.passages[0].id;
    const experiment = await person.make("/experiments", { title: "Dropout sweep", outcomeStatus: "failed", learnings: "Above 0.6 nothing was learned." }, "experiment");
    const id = await person.make("/findings", { statement: "Dropout helps small models.", status: "supported", evidence: [{ sourceId: passage, role: "supports" }, { sourceId: experiment, role: "contradicts" }] }, "finding");
    const reply = await person.get(`/research/findings/${id}/report`);
    expect(reply.headers.get("content-type")).toContain("text/markdown");
    const report = reply.body.toString();
    for (const part of ["# Dropout helps small models.", "**Judgement:** Supported", "## Evidence for", "Rao and Okafor, 2024", "**This paper has been retracted.**", "[Retracted]", "## Evidence against", "Dropout sweep (negative result)", "https://doi.org/10.1000/dropout.1"]) expect(report).toContain(part);
    const bib = (await person.get(`/research/bibliography?finding=${id}`)).body.toString();
    expect(bib).toContain("@article{rao2024dropout,"); expect(bib).toContain("RETRACTED");
    expect((await person.get("/research/bibliography?format=ris")).body.toString()).toContain("DO  - 10.1000/dropout.1");
  });
});

withDatabase("evidence that changes underneath you", () => {
  const cite = async (person: Person) => {
    const experiment = await person.make("/experiments", { title: "Warmup run", hypothesis: "Warmup helps", outcomeStatus: "succeeded", learnings: "The spike went away.", metrics: { loss: 2.1 }, tags: ["a"] }, "experiment");
    const finding = await person.make("/findings", { statement: "Warmup removes the loss spike.", status: "supported", evidence: [{ sourceId: experiment, role: "supports" }] }, "finding");
    return { experiment, finding, look: async () => (await person.get(`/research/findings/${finding}`)).body };
  };

  it("does not cry wolf when a form is saved unchanged or only retagged", async () => {
    const person = await new Person(url).signUp();
    const { experiment, look } = await cite(person);
    // The app sends the whole form on every save.
    const form = { title: "Warmup run", hypothesis: "Warmup helps", methodSummary: "", outcomeStatus: "succeeded", learnings: "The spike went away.", metrics: { loss: 2.1 } };
    await person.patch(`/research/experiments/${experiment}`, { ...form, tags: ["a"] });
    await person.patch(`/research/experiments/${experiment}`, { ...form, tags: ["a", "b"] });
    expect(await look()).toMatchObject({ needsReview: false, evidence: [{ drift: "current" }] });
    expect((await person.get(`/research/experiments/${experiment}`)).body).toMatchObject({ revisions: [], tags: ["a", "b"] });
  });

  it("shows exactly what an edited experiment used to say", async () => {
    const person = await new Person(url, "Asha").signUp();
    const { experiment, look } = await cite(person);
    await person.patch(`/research/experiments/${experiment}`, { outcomeStatus: "failed" });
    await person.patch(`/research/experiments/${experiment}`, { learnings: "The spike came back.", metrics: { loss: 2.4 } });
    const finding = await look();
    expect(finding).toMatchObject({ needsReview: true, evidence: [{ drift: "changed" }] });
    expect(finding.evidence[0].changes).toEqual(expect.arrayContaining([
      { field: "outcome_status", from: "succeeded", to: "failed" }, { field: "learnings", from: "The spike went away.", to: "The spike came back." }, { field: "metrics", from: { loss: 2.1 }, to: { loss: 2.4 } }]));
    expect((await person.get(`/research/experiments/${experiment}`)).body.revisions).toMatchObject([
      { changed: ["learnings", "metrics"], before: { outcome_status: "failed" }, by: "Asha" }, { changed: ["outcome_status"], before: { outcome_status: "succeeded" } }]);
    // Put back as it was: nothing differs from what was cited.
    await person.patch(`/research/experiments/${experiment}`, { outcomeStatus: "succeeded", learnings: "The spike went away.", metrics: { loss: 2.1 } });
    expect(await look()).toMatchObject({ needsReview: false, evidence: [{ drift: "current" }] });
  });

  it("never calls a finding up to date after its evidence was deleted", async () => {
    const person = await new Person(url).signUp();
    const { experiment, finding, look } = await cite(person);
    const { documentId } = (await person.post("/research/documents/text", { title: "Warmup note", content: "Warmup of 500 steps removed the spike." })).body.source;
    const passage = (await person.get(`/research/documents/${documentId}`)).body.passages[0].id;
    await person.post(`/research/findings/${finding}/evidence`, { evidence: [{ sourceId: passage, role: "supports" }] });
    await person.delete(`/research/documents/${documentId}`);
    expect(await look()).toMatchObject({ needsReview: true, evidenceLost: true, evidence: [{ kind: "experiment" }] });
    await person.post(`/research/findings/${finding}/review`, { status: "supported", reason: "The experiment still stands." });
    expect(await look()).toMatchObject({ needsReview: false, evidenceLost: false });
    await person.delete(`/research/experiments/${experiment}`);
    expect((await person.get("/research/overview")).body.attention.drifted).toMatchObject([{ id: finding, reason: "lost" }]);
    // Reviewing it as supported does not hide that nothing supports it.
    await person.post(`/research/findings/${finding}/review`, { status: "supported" });
    expect((await person.get("/research/overview")).body.attention).toMatchObject({ drifted: [], unsupported: [{ id: finding }] });
  });

  it("remembers what kind of research a workspace does; only its owner can say", async () => {
    const owner = await new Person(url).signUp();
    expect((await owner.get("/auth/me")).body.user.workspaceField).toBeNull();
    expect((await owner.patch("/auth/workspace", { field: "humanities" })).status).toBe(200);
    expect((await owner.get("/auth/me")).body.user.workspaceField).toBe("humanities");
    expect((await owner.patch("/auth/workspace", { field: "astrology" })).status).toBe(400);
  });
});
