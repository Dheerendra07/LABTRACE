import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseConfigured } from "./db/pool";
import { makePdf, Person, startServer } from "./test/client";

let url = "";
let close: () => Promise<void> = async () => undefined;
beforeAll(async () => { ({ url, close } = await startServer()); });
afterAll(async () => { await close(); });
const withDatabase = databaseConfigured ? describe : describe.skip;

const send = (person: Person, data: unknown) => {
  const form = new FormData();
  form.append("file", new Blob([typeof data === "string" ? data : JSON.stringify(data)], { type: "application/json" }), "export.json");
  return person.post("/auth/workspaces/restore", form);
};
const original = (person: Person, version: string, content: Buffer) => {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(content)]), "original");
  return person.post(`/research/originals/${version}`, form);
};
const exported = async (person: Person) => (await person.get("/research/export")).body;
/** What people see, without the ids and names that are meant to differ. */
const seen = async (person: Person) => {
  const read = async (path: string) => (await person.get(`/research${path}`)).body;
  const [overview, findings, experiments, documents, graph, answers] = await Promise.all([read("/overview"), read("/findings"), read("/experiments"), read("/documents"), read("/graph"), read("/answers")]);
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value, (key, item) => /^(id|.*Id|from|to|createdBy|addedBy|askedBy|by|activity)$/.test(key) ? undefined : item));
  // Which side of a disagreement comes first depends on ids.
  for (const item of overview.attention.conflicts) item.sides = [item.left, item.right].sort((a, b) => a.title.localeCompare(b.title));
  for (const item of overview.attention.conflicts) { delete item.left; delete item.right; }
  return plain({ counts: overview.counts, attention: overview.attention, unfinished: overview.unfinished, findings: findings.findings, experiments: experiments.experiments, documents: documents.documents, labels: graph.edges.map((edge: { label: string }) => edge.label).sort(), answers: answers.answers });
};

withDatabase("backups", () => {
  it("brings a whole workspace back on another account, judgements and originals included", async () => {
    const [person, newcomer] = await Promise.all([new Person(url, "Asha Rao").signUp(), new Person(url, "Asha Again").signUp()]);
    // The example has a retraction, a repeat, a disagreement and an open plan. Add an edit, a new version, an answer and a PDF.
    await person.post("/auth/workspaces/example");
    const { experiments } = (await person.get("/research/experiments")).body;
    const nap = experiments.find((item: { title: string }) => item.title === "Twenty minute nap before a word test");
    await person.patch(`/research/experiments/${nap.id}`, { learnings: "Recall rose in the dark room." });
    const note = await person.make("/documents/text", { title: "Protocol", content: "Dim the lights before every session." }, "source");
    await person.post("/research/documents/text", { title: "Protocol", content: "Dim the lights and wait ten minutes.", documentId: note });
    const pdf = new FormData();
    pdf.append("file", new Blob([new Uint8Array(makePdf(["Participants slept in a dark and quiet room before the recall test."]))], { type: "application/pdf" }), "sleep.pdf");
    expect((await person.post("/research/documents/pdf", pdf)).status).toBe(201);
    const topics = await Promise.all(["Sleep", "Recall"].map((name) => person.make("/entities", { name, entityType: "question" }, "entity")));
    expect((await person.post("/research/relationships", { sourceEntityId: topics[0], targetEntityId: topics[1], relationType: "improves" })).status).toBe(201);
    expect((await person.post("/research/ask", { question: "Does a short nap improve word recall?" })).body.status).toBe("answered");

    const backup = await exported(person);
    expect(backup.files.length).toBe(5);
    const { files, ...records } = backup;
    const reply = await send(newcomer, records);
    expect(reply).toMatchObject({ status: 201, body: { name: "Example: naps and memory (restored)", counts: { experiments: 3, findings: 2, answers: 1 } } });
    for (const file of files) expect((await original(newcomer, reply.body.originals[file.version], Buffer.from(file.base64, "base64"))).status).toBe(201);

    expect(await seen(newcomer)).toEqual(await seen(person));
    const { answers } = (await newcomer.get("/research/answers")).body;
    const answer = (await newcomer.get(`/research/answers/${answers[0].id}`)).body;
    expect(answer.verification.receiptIntact).toBe(true);
    expect(new Set(answer.verification.sources.map((item: { state: string }) => item.state))).toEqual(new Set(["intact"]));
    const file = files.find((item: { base64: string }) => Buffer.from(item.base64, "base64").toString("latin1").startsWith("%PDF"));
    const back = await newcomer.get(`/research/originals/${reply.body.originals[file.version]}`);
    expect(back.body.equals(Buffer.from(file.base64, "base64"))).toBe(true);
    // Saying two results can both be right also survives, whichever way round the new ids fall.
    const [clash] = (await person.get("/research/overview")).body.attention.conflicts;
    expect((await person.post("/research/conflicts/dismiss", { left: clash.left.id, right: clash.right.id })).status).toBe(200);
    expect((await send(newcomer, await exported(person))).status).toBe(201);
    expect((await newcomer.get("/research/overview")).body.attention.conflicts).toEqual([]);
    // The log starts afresh, says where this came from, and doesn't list receipts to readers.
    const { activity } = (await newcomer.get("/research/activity")).body;
    expect(activity[0]).toMatchObject({ action: "workspace.restored", metadata: { from: "Example: naps and memory", findings: 2 } });
    expect(activity[0].metadata.receipts).toBeUndefined();
    expect((await newcomer.get("/research/activity/verify")).body.intact).toBe(true);
    // A colleague's work isn't credited to whoever restores it; your own is.
    expect((await newcomer.get("/research/findings")).body.findings[0].createdBy).toBeNull();
    expect((await send(person, records)).status).toBe(201);
    expect((await person.get("/research/findings")).body.findings[0].createdBy).toBe("Asha Rao");
    // The restored copy can itself be backed up.
    expect((await exported(newcomer)).findings).toHaveLength(2);
  });

  it("refuses files that are damaged, forged or not backups, and leaves nothing behind", async () => {
    const person = await new Person(url).signUp();
    await person.make("/documents/text", { title: "Field notes", content: "The river was high after the rain." }, "source");
    const { files, ...good } = await exported(person);
    const change = (edit: (copy: any) => void) => { const copy = structuredClone(good); edit(copy); return copy; };
    const cases: Array<[unknown, string]> = [
      ["not json", "NOT_A_BACKUP"], [{ hello: 1 }, "NOT_A_BACKUP"], [{ format: "labtrace-export-v1" }, "BACKUP_TOO_OLD"],
      // A page that would run in the browser when a colleague opens the original.
      [change((copy) => { copy.versions[0].mime_type = "text/html"; }), "BACKUP_DAMAGED"],
      [change((copy) => { copy.passages[0].document_version_id = crypto.randomUUID(); }), "BACKUP_DAMAGED"],
      [change((copy) => { copy.passages[0].ordinal = "first"; }), "BACKUP_DAMAGED"],
      [change((copy) => { copy.documents.push(copy.documents[0]); }), "BACKUP_DAMAGED"],
      [change((copy) => { delete copy.findings; }), "BACKUP_DAMAGED"],
      [change((copy) => { copy.documents[0].document_type = "script"; }), "BACKUP_DAMAGED"],
      [change((copy) => { copy.versions[0].byte_size = 900_000_000; }), "STORAGE_FULL"]
    ];
    for (const [data, code] of cases) expect((await send(person, data)).body.error?.code).toBe(code);
    expect((await person.get("/auth/me")).body.workspaces).toHaveLength(1);

    const reply = await send(person, good);
    const version = Object.values(reply.body.originals)[0] as string;
    expect((await original(person, version, Buffer.from("something else"))).body.error.code).toBe("ORIGINAL_MISMATCH");
    // Nobody else can write into it.
    const stranger = await new Person(url).signUp();
    expect((await original(stranger, version, Buffer.from(files[0].base64, "base64"))).status).toBe(404);
    expect((await original(person, version, Buffer.from(files[0].base64, "base64"))).status).toBe(201);
  });
});
