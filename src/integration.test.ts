import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { env } from "./config/env";
import { databaseConfigured, pool } from "./db/pool";
import { makePdf, pdfForm, Person, startServer } from "./test/client";

let url = "";
let close: () => Promise<void> = async () => undefined;
beforeAll(async () => { ({ url, close } = await startServer()); });
afterAll(async () => { await close(); });

describe("without signing in", () => {
  it("reports liveness and readiness separately", async () => {
    const visitor = new Person(url);
    expect((await visitor.send("GET", "/health")).body).toMatchObject({ status: "ok", service: "labtrace-api" });
    expect([200, 503]).toContain((await visitor.send("GET", "/health/ready")).status);
  });

  it("serves the app, and every file it refers to exists", async () => {
    const visitor = new Person(url);
    expect((await visitor.send("GET", "/")).headers.get("location")).toBe("/console/");
    const page = await visitor.send("GET", "/console/");
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
    const files = [...page.body.toString().matchAll(/(?:src|href)="(\/console\/[^"]+)"/g)].map((match) => match[1]!);
    expect(files.length).toBeGreaterThan(3);
    for (const file of files) expect((await visitor.send("GET", file)).status, file).toBe(200);
  });

  it("refuses research data, bad JSON and unknown routes cleanly", async () => {
    const visitor = new Person(url);
    expect(await visitor.get("/research/overview")).toMatchObject({ status: 401, body: { error: { code: "AUTHENTICATION_REQUIRED" } } });
    expect(await visitor.send("GET", "/missing")).toMatchObject({ status: 404, body: { error: { code: "NOT_FOUND" } } });
    const broken = await fetch(`${url}/api/v1/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{nope" });
    expect(broken.status).toBe(400);
  });
});

const withDatabase = databaseConfigured ? describe : describe.skip;

withDatabase("accounts", () => {
  // First on purpose: operator setup only works while no account exists.
  it("lets an operator claim the default workspace exactly once", async () => {
    const operator = new Person(url);
    const open = (await operator.get("/auth/status")).body.bootstrapRequired;
    const setup = () => operator.send("POST", "/api/v1/auth/bootstrap", { email: operator.email, password: operator.password, displayName: "Operator" }, { Authorization: `Bearer ${env.LABTRACE_ADMIN_TOKEN}` });
    if (!env.LABTRACE_ADMIN_TOKEN) return;
    expect((await setup()).status).toBe(open ? 201 : 409);
    expect((await setup()).status).toBe(409);
  });

  it("gives anyone who signs up a private workspace they own", async () => {
    const person = await new Person(url, "Asha Rao").signUp();
    expect(person.recoveryCode).toMatch(/^([A-Z2-9]{4}-){4}[A-Z2-9]{4}$/);
    const me = await person.get("/auth/me");
    expect(me.body.user).toMatchObject({ email: person.email, role: "owner", workspaceName: "Asha’s lab" });
    expect(me.body.workspaces).toHaveLength(1);
    expect((await person.get("/research/overview")).body.counts).toMatchObject({ sources: 0, experiments: 0, findings: 0 });
  });

  it("rejects duplicate emails, weak passwords and forged cross-site requests", async () => {
    const person = await new Person(url).signUp();
    const copy = new Person(url);
    const attempt = (overrides: object) => copy.post("/auth/signup", { email: copy.email, password: copy.password, displayName: "Copy", ...overrides });
    expect((await attempt({ email: person.email.toUpperCase() })).body.error.code).toBe("ACCOUNT_EXISTS");
    expect((await attempt({ password: "short" })).status).toBe(400);
    expect((await attempt({ password: "aaaaaaaaaaaaaaaa" })).body.error.code).toBe("WEAK_PASSWORD");
    expect((await person.send("POST", "/api/v1/research/experiments", { title: "Forged", outcomeStatus: "failed" }, { "X-Labtrace-CSRF": "wrong" })).body.error.code).toBe("CSRF_VALIDATION_FAILED");
    expect((await person.send("POST", "/api/v1/research/experiments", { title: "Forged", outcomeStatus: "failed" }, { Origin: "https://evil.example" })).body.error.code).toBe("CROSS_ORIGIN_REQUEST");
  });

  it("locks an account after repeated wrong passwords, and the recovery code gets back in once", async () => {
    const person = await new Person(url).signUp();
    const code = person.recoveryCode;
    const guesser = new Person(url);
    for (let i = 0; i < 8; i += 1) expect((await guesser.post("/auth/login", { email: person.email, password: "wrong password here" })).status).toBe(401);
    expect((await guesser.post("/auth/login", { email: person.email, password: person.password })).body.error.code).toBe("ACCOUNT_LOCKED");

    const returning = new Person(url);
    const recovered = await returning.post("/auth/recover", { email: person.email, recoveryCode: code.toLowerCase(), newPassword: "a brand new passphrase" });
    expect(recovered.status).toBe(200);
    expect(recovered.body.recoveryCode).not.toBe(code);
    expect((await person.get("/auth/me")).status).toBe(401); // every older session is signed out
    expect((await returning.post("/auth/recover", { email: person.email, recoveryCode: code, newPassword: "a brand new passphrase" })).status).toBe(401);
  });

  it("changes a password, lists devices and signs others out", async () => {
    const phone = await new Person(url).signUp();
    const laptop = new Person(url);
    expect((await laptop.post("/auth/login", { email: phone.email, password: phone.password })).status).toBe(200);
    expect((await phone.get("/auth/sessions")).body.sessions).toHaveLength(2);
    expect((await phone.post("/auth/password", { currentPassword: "not it at all", newPassword: "another good passphrase" })).status).toBe(403);
    expect((await phone.post("/auth/password", { currentPassword: phone.password, newPassword: "another good passphrase" })).status).toBe(200);
    expect((await laptop.get("/auth/me")).status).toBe(401);
    expect((await phone.get("/auth/me")).status).toBe(200);
  });

  it("deletes an account together with its data", async () => {
    const person = await new Person(url).signUp();
    await person.make("/experiments", { title: "To be erased", outcomeStatus: "failed" }, "experiment");
    const workspaceId = (await person.get("/auth/me")).body.user.workspaceId;
    expect((await person.post("/auth/account/delete", { currentPassword: person.password })).status).toBe(200);
    const left = await pool!.query("SELECT (SELECT count(*) FROM workspaces WHERE id = $1) + (SELECT count(*) FROM experiments WHERE workspace_id = $1) + (SELECT count(*) FROM users WHERE id = $2) AS n", [workspaceId, person.id]);
    expect(Number(left.rows[0].n)).toBe(0);
  });
});

withDatabase("keeping workspaces apart", () => {
  it("never lets one person read, change or link another person's records", async () => {
    const [alice, mallory] = await Promise.all([new Person(url, "Alice").signUp(), new Person(url, "Mallory").signUp()]);
    const secret = `zirconium lattice ${randomUUID()}`;
    const doc = (await alice.post("/research/documents/text", { title: "Alice private note", content: `The ${secret} annealed cleanly at 900 degrees.` })).body.source;
    const experiment = await alice.make("/experiments", { title: `Annealing the ${secret}`, outcomeStatus: "failed" }, "experiment");
    const passage = (await alice.get(`/research/documents/${doc.documentId}`)).body.passages[0].id;
    const finding = await alice.make("/findings", { statement: "Annealing worked at 900 degrees.", status: "supported", evidence: [{ sourceId: passage, role: "supports" }] }, "finding");
    const entity = await alice.make("/entities", { entityType: "method", name: `Annealing ${secret}` }, "entity");
    const answer = (await alice.post("/research/ask", { question: `What happened to the ${secret}?` })).body;
    expect(answer.status).toBe("answered");

    const reads = [`documents/${doc.documentId}`, `originals/${doc.versionId}`, `experiments/${experiment}`, `findings/${finding}`, `answers/${answer.id}`];
    for (const path of reads) {
      expect((await alice.get(`/research/${path}`)).status, `alice ${path}`).toBe(200);
      expect((await mallory.get(`/research/${path}`)).status, `mallory ${path}`).toBe(404);
    }
    for (const path of [`documents/${doc.documentId}`, `experiments/${experiment}`, `findings/${finding}`, `answers/${answer.id}`, `entities/${entity}`]) {
      expect((await mallory.delete(`/research/${path}`)).status, `delete ${path}`).toBe(404);
    }
    expect((await mallory.patch(`/research/experiments/${experiment}`, { title: "Hijacked" })).status).toBe(404);
    expect((await mallory.patch(`/research/documents/${doc.documentId}`, { title: "Hijacked" })).status).toBe(404);
    expect((await mallory.post(`/research/findings/${finding}/review`, { status: "contradicted" })).status).toBe(404);
    expect((await mallory.post("/research/documents/text", { title: "Injected version", content: "Injected into another library.", documentId: doc.documentId })).status).toBe(404);
    expect((await mallory.post("/research/findings", { statement: "Stolen evidence is linked here.", status: "supported", evidence: [{ sourceId: passage, role: "supports" }] })).status).toBe(404);
    expect((await mallory.post("/research/experiments", { title: "Repeat of a private run", outcomeStatus: "failed", parentExperimentId: experiment })).status).toBe(404);
    const own = await mallory.make("/entities", { entityType: "method", name: "Mine" }, "entity");
    expect((await mallory.post("/research/relationships", { sourceEntityId: own, targetEntityId: entity, relationType: "uses" })).status).toBe(404);

    for (const path of ["documents", "experiments", "findings", "answers", "graph", "activity", "overview", "conflicts", `search?q=zirconium`, "export"]) {
      expect(JSON.stringify((await mallory.get(`/research/${path}`)).body), path).not.toContain(secret);
    }
    expect((await mallory.post("/research/ask", { question: `What happened to the ${secret}?` })).body.status).toBe("no_evidence");
    expect((await mallory.post("/research/experiments/preflight", { title: `Annealing the ${secret}` })).body.verdict).toBe("new");
    expect((await alice.get(`/research/experiments/${experiment}`)).body.title).toContain(secret);
  });

  it("shares a workspace only by invitation, with view-only and removal enforced", async () => {
    const [owner, guest] = await Promise.all([new Person(url, "Owner").signUp(), new Person(url, "Guest").signUp()]);
    const workspaceId = (await owner.get("/auth/me")).body.user.workspaceId;
    expect((await guest.post(`/auth/workspaces/${workspaceId}/open`)).status).toBe(404);

    const { token } = (await owner.post("/auth/invitations", { email: guest.email, role: "viewer" })).body.invitation;
    const stranger = await new Person(url).signUp();
    expect((await stranger.post("/auth/invitations/join", { token })).status).toBe(403);
    expect((await guest.post("/auth/invitations/preview", { token })).body.invitation).toMatchObject({ workspaceName: "Owner’s lab", accountExists: true });
    expect((await guest.post("/auth/invitations/join", { token })).status).toBe(200);
    expect((await guest.post("/auth/invitations/join", { token })).status).toBe(409);

    expect((await guest.get("/auth/me")).body).toMatchObject({ user: { role: "viewer", workspaceId }, workspaces: [{}, {}] });
    expect((await guest.post("/research/experiments", { title: "Not allowed", outcomeStatus: "failed" })).status).toBe(403);
    expect((await guest.get("/research/export")).status).toBe(403);
    expect((await guest.get("/research/experiments")).status).toBe(200);
    expect((await owner.patch(`/auth/members/${guest.id}/role`, { role: "researcher" })).status).toBe(200);
    expect((await guest.post("/research/experiments", { title: "Now allowed", outcomeStatus: "failed" })).status).toBe(201);
    expect((await owner.post("/auth/account/delete", { currentPassword: owner.password })).body.error.code).toBe("WORKSPACE_HAS_MEMBERS");
    expect((await guest.delete(`/auth/members/${owner.id}`)).status).toBe(403);

    expect((await owner.delete(`/auth/members/${guest.id}`)).status).toBe(200);
    expect((await guest.get("/auth/me")).body.user).toMatchObject({ workspaceName: "Guest’s lab", role: "owner" });
  });

  it("creates an account straight from an invitation", async () => {
    const owner = await new Person(url, "Owner").signUp();
    const invited = new Person(url);
    const { token, id } = (await owner.post("/auth/invitations", { email: invited.email, role: "researcher" })).body.invitation;
    const accepted = await invited.post("/auth/invitations/accept", { token, displayName: "New Colleague", password: invited.password });
    expect(accepted).toMatchObject({ status: 201, body: { user: { email: invited.email, role: "researcher", workspaceName: "Owner’s lab" } } });
    expect((await owner.post(`/auth/invitations/${id}/revoke`)).status).toBe(404); // already used
  });
});

withDatabase("research", () => {
  const ABSTRACT = "We study dropout regularisation in small language models. Dropout of 0.5 reduced validation loss from 2.31 to 2.08 on the 10M token corpus. Weight decay had no measurable effect on the same corpus. All runs used three random seeds.";

  it("keeps an uploaded PDF, its real title, its pages and the exact original", async () => {
    const person = await new Person(url).signUp();
    const pdf = makePdf([ABSTRACT, "Limitations. The corpus is small and results may not transfer to larger models trained on web text."], "Dropout in Small Language Models");
    const added = await person.post("/research/documents/pdf", pdfForm(pdf, "smith_2024.pdf"));
    expect(added).toMatchObject({ status: 201, body: { source: { title: "Dropout in Small Language Models", version: 1, pageCount: 2, readablePages: 2 } } });
    const { documentId, versionId } = added.body.source;
    expect(Buffer.compare((await person.get(`/research/originals/${versionId}`)).body, pdf)).toBe(0);
    expect((await person.get(`/research/documents/${documentId}`)).body.passages.map((p: { page: number }) => p.page)).toEqual([1, 2]);
    expect((await person.post("/research/documents/pdf", pdfForm(pdf))).body.error).toMatchObject({ code: "DUPLICATE_SOURCE", details: { documentId } });
    expect((await person.post("/research/documents/pdf", pdfForm(Buffer.from("not a pdf at all")))).status).toBe(422);
  });

  it("answers an ordinary question word for word from the sources, and stays silent otherwise", async () => {
    const person = await new Person(url).signUp();
    await person.post("/research/documents/pdf", pdfForm(makePdf([ABSTRACT])));
    const experiment = await person.make("/experiments", { title: "Dropout sweep on tiny corpus", hypothesis: "Higher dropout reduces overfitting", outcomeStatus: "failed", learnings: "Dropout above 0.6 stopped the model from learning at all." }, "experiment");

    const reply = (await person.post("/research/ask", { question: "What did we learn when we tried higher dropout to stop overfitting?" })).body;
    expect(reply).toMatchObject({ status: "answered", mode: "extractive" });
    expect(reply.answer).toContain("Dropout above 0.6 stopped the model from learning at all.");
    expect(reply.evidence.map((item: { sourceId: string }) => item.sourceId)).toContain(experiment);

    const unrelated = (await person.post("/research/ask", { question: "Which volcano erupted in Iceland during spring?" })).body;
    expect(unrelated).toMatchObject({ status: "no_evidence", points: [] });
  });

  it("saves a receipt that notices when a source changes afterwards", async () => {
    const person = await new Person(url).signUp();
    const experiment = await person.make("/experiments", { title: "Learning rate warmup", outcomeStatus: "succeeded", learnings: "Warmup of 500 steps removed the loss spike." }, "experiment");
    const { id } = (await person.post("/research/ask", { question: "Did learning rate warmup help the loss spike?" })).body;
    expect((await person.get(`/research/answers/${id}`)).body.verification).toMatchObject({ receiptIntact: true, sources: [{ state: "intact" }] });
    await person.patch(`/research/experiments/${experiment}`, { learnings: "Actually the spike came back in later runs." });
    expect((await person.get(`/research/answers/${id}`)).body.verification).toMatchObject({ receiptIntact: true, sources: [{ state: "changed" }] });
    await pool!.query("UPDATE research_answers SET answer = 'Something nobody said' WHERE id = $1", [id]);
    expect((await person.get(`/research/answers/${id}`)).body.verification.receiptIntact).toBe(false);
  });

  it("warns before repeating a failed experiment, and not about unrelated ones", async () => {
    const person = await new Person(url).signUp();
    await person.make("/experiments", { title: "Label smoothing for small vision models", hypothesis: "Label smoothing improves calibration", outcomeStatus: "failed", learnings: "Accuracy dropped two points." }, "experiment");
    await person.make("/experiments", { title: "Cosine schedule on ImageNet subset", hypothesis: "Cosine decay converges faster", outcomeStatus: "succeeded" }, "experiment");
    const repeat = (await person.post("/research/experiments/preflight", { title: "Try label smoothing on vision models", hypothesis: "Smoothing labels should improve calibration" })).body;
    expect(repeat.verdict).toBe("failed_before");
    expect(repeat.attempts).toHaveLength(1);
    expect(repeat.attempts[0].learnings).toBe("Accuracy dropped two points.");
    expect((await person.post("/research/experiments/preflight", { title: "Quantise embeddings to 4 bits" })).body.verdict).toBe("new");
  });

  it("flags a finding when a new version drops the passage it relied on, until it is reviewed", async () => {
    const person = await new Person(url).signUp();
    const { documentId } = (await person.post("/research/documents/pdf", pdfForm(makePdf([ABSTRACT])))).body.source;
    const passage = (await person.get(`/research/documents/${documentId}`)).body.passages[0].id;
    const id = await person.make("/findings", { statement: "Dropout of 0.5 helps small models.", status: "supported", evidence: [{ sourceId: passage, role: "supports" }] }, "finding");
    const look = async () => (await person.get(`/research/findings/${id}`)).body;
    expect(await look()).toMatchObject({ needsReview: false, evidence: [{ drift: "current" }] });

    // The same text on a different page is not a change.
    const moved = await person.post("/research/documents/pdf", pdfForm(makePdf(["A new cover page for the camera ready version of this paper.", ABSTRACT]), "v2.pdf", { documentId }));
    expect(moved.body.source).toMatchObject({ documentId, version: 2 });
    expect(await look()).toMatchObject({ needsReview: false, evidence: [{ drift: "carried_over", version: 1, latestVersion: 2 }] });

    await person.post("/research/documents/pdf", pdfForm(makePdf(["Erratum. We withdraw our earlier regularisation claims after finding a data leak between the splits."]), "v3.pdf", { documentId }));
    expect(await look()).toMatchObject({ needsReview: true, evidence: [{ drift: "removed", latestVersion: 3 }] });
    expect((await person.get("/research/overview")).body.attention.drifted).toMatchObject([{ id }]);

    await person.post(`/research/findings/${id}/review`, { status: "inconclusive", reason: "The authors withdrew the claim." });
    expect(await look()).toMatchObject({ needsReview: false, status: "inconclusive", history: [{ from: "supported", to: "inconclusive", reason: "The authors withdrew the claim." }, { to: "supported" }] });
    // Superseded text is not offered as an answer.
    expect((await person.post("/research/ask", { question: "What reduced validation loss on the token corpus?" })).body.status).toBe("no_evidence");
  });

  it("counts independent sources once and surfaces opposite conclusions", async () => {
    const person = await new Person(url).signUp();
    const a = await person.make("/experiments", { title: "Gradient clipping stabilises training of transformers", outcomeStatus: "succeeded" }, "experiment");
    const b = await person.make("/experiments", { title: "Gradient clipping stabilises transformers in training", outcomeStatus: "failed" }, "experiment");
    const id = await person.make("/findings", { statement: "Gradient clipping stabilises training.", status: "supported", evidence: [{ sourceId: a, role: "supports" }, { sourceId: b, role: "contradicts" }] }, "finding");
    expect((await person.get(`/research/findings/${id}`)).body).toMatchObject({ balance: { supports: 1, contradicts: 1 }, suggestedStatus: "inconclusive" });
    const { attention } = (await person.get("/research/overview")).body;
    expect(attention.mismatched).toMatchObject([{ id }]);
    expect(attention.conflicts).toHaveLength(1);
    await person.post("/research/conflicts/dismiss", { left: a, right: b });
    expect((await person.get("/research/conflicts")).body.conflicts).toHaveLength(0);
  });

  it("follows repeats as one family and refuses loops", async () => {
    const person = await new Person(url).signUp();
    const first = await person.make("/experiments", { title: "Original run", outcomeStatus: "succeeded" }, "experiment");
    const second = await person.make("/experiments", { title: "Repeat one", outcomeStatus: "failed", parentExperimentId: first }, "experiment");
    const third = await person.make("/experiments", { title: "Repeat two", outcomeStatus: "succeeded", parentExperimentId: second }, "experiment");
    expect((await person.get(`/research/experiments/${third}`)).body.lineage.map((run: { id: string }) => run.id)).toEqual([first, second, third]);
    expect((await person.patch(`/research/experiments/${first}`, { parentExperimentId: third })).body.error.code).toBe("LINEAGE_LOOP");
  });

  it("detects tampering with the activity log, even under parallel writes", async () => {
    const person = await new Person(url).signUp();
    await Promise.all(Array.from({ length: 12 }, (_, i) => person.make("/entities", { entityType: "method", name: `Method ${i}` }, "entity")));
    const intact = (await person.get("/research/activity/verify")).body;
    expect(intact).toMatchObject({ intact: true, entries: 13, brokenAt: null });
    const { workspaceId } = (await person.get("/auth/me")).body.user;
    await pool!.query("UPDATE audit_events SET metadata = '{\"name\":\"Rewritten\"}' WHERE workspace_id = $1 AND chain_seq = 5", [workspaceId]);
    expect((await person.get("/research/activity/verify")).body).toMatchObject({ intact: false, brokenAt: 5 });
    await pool!.query("DELETE FROM audit_events WHERE workspace_id = $1 AND chain_seq = 5", [workspaceId]);
    expect((await person.get("/research/activity/verify")).body.intact).toBe(false);
  });

  it("finds records while typing and exports everything", async () => {
    const person = await new Person(url).signUp();
    await person.make("/experiments", { title: "Tokeniser vocabulary ablation", outcomeStatus: "inconclusive" }, "experiment");
    expect((await person.get("/research/search?q=vocab")).body.results[0]).toMatchObject({ title: "Tokeniser vocabulary ablation", outcome: "inconclusive" });
    expect((await person.get("/research/search?q=%27%20%3A*%20%7C%20%5C")).status).toBe(200); // hostile characters
    const data = (await person.get("/research/export")).body;
    expect(data).toMatchObject({ format: "labtrace-export-v2", experiments: [{ title: "Tokeniser vocabulary ablation" }] });
  });
});
