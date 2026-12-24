import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database, databaseConfigured } from "./db/pool";
import { DatabaseStore } from "./db/rate-limit-store";
import { tidyUp } from "./services/upkeep";
import { Person, startServer } from "./test/client";

let url = "";
let close: () => Promise<void> = async () => undefined;
beforeAll(async () => { ({ url, close } = await startServer()); });
afterAll(async () => { await close(); });

const withDatabase = databaseConfigured ? describe : describe.skip;
const team = async () => {
  const [owner, colleague] = await Promise.all([new Person(url, "Asha Rao").signUp(), new Person(url, "Ben Okafor").signUp()]);
  const { token } = (await owner.post("/auth/invitations", { email: colleague.email, role: "researcher" })).body.invitation;
  await colleague.post("/auth/invitations/join", { token });
  return { owner, colleague };
};

withDatabase("saving safely", () => {
  it("makes one record when a lost reply causes the same save to be sent again", async () => {
    const [person, other] = await Promise.all([new Person(url).signUp(), new Person(url).signUp()]);
    const id = randomUUID();
    const body = { id, title: "Annealing at 400 degrees", outcomeStatus: "succeeded" };
    const replies = await Promise.all([person.post("/research/experiments", body), person.post("/research/experiments", body)]);
    expect(replies.map((reply) => [reply.status, reply.body.experiment.id])).toEqual([[201, id], [201, id]]);
    expect((await person.get("/research/experiments")).body.experiments).toHaveLength(1);
    const finding = { id: randomUUID(), statement: "Annealing at 400 degrees works.", status: "supported", evidence: [{ sourceId: id, role: "supports" }] };
    for (let i = 0; i < 2; i += 1) expect((await person.post("/research/findings", finding)).status).toBe(201);
    expect((await person.get(`/research/findings/${finding.id}`)).body.history).toHaveLength(1);
    // Somebody else cannot learn about or claim it.
    expect((await other.post("/research/experiments", body)).body.error.code).toBe("ALREADY_EXISTS");
    expect((await other.get("/research/experiments")).body.experiments).toHaveLength(0);
  });

  it("refuses to overwrite an experiment someone else changed, and says who did", async () => {
    const { owner, colleague } = await team();
    const id = await owner.make("/experiments", { title: "Load test of bracket C", outcomeStatus: "not_run" }, "experiment");
    const seen = (await owner.get(`/research/experiments/${id}`)).body.revision;
    expect((await colleague.patch(`/research/experiments/${id}`, { learnings: "The rig slips above 4 kN.", revision: seen })).body.revision).toBe(seen + 1);
    const late = await owner.patch(`/research/experiments/${id}`, { learnings: "Held at 4 kN.", revision: seen });
    expect(late).toMatchObject({ status: 409, body: { error: { code: "EDIT_CONFLICT", details: { by: "Ben Okafor", revision: seen + 1 } } } });
    expect((await owner.get(`/research/experiments/${id}`)).body.learnings).toBe("The rig slips above 4 kN.");
    // Saving unchanged values is not a change, and clients that send no revision still work.
    expect((await owner.patch(`/research/experiments/${id}`, { learnings: "The rig slips above 4 kN.", revision: seen + 1 })).body.revision).toBe(seen + 1);
    expect((await owner.patch(`/research/experiments/${id}`, { tags: ["rig"] })).body.revision).toBe(seen + 2);
  });

  it("does not count a change as reviewed when it arrived after the finding was opened", async () => {
    const { owner, colleague } = await team();
    const experiment = await owner.make("/experiments", { title: "Load test of bracket D", outcomeStatus: "succeeded", learnings: "Holds." }, "experiment");
    const finding = await owner.make("/findings", { statement: "Bracket D holds the rated load.", status: "supported", evidence: [{ sourceId: experiment, role: "supports" }] }, "finding");
    const opened = (await owner.get(`/research/findings/${finding}`)).body;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await colleague.patch(`/research/experiments/${experiment}`, { outcomeStatus: "failed" });
    expect((await owner.post(`/research/findings/${finding}/review`, { status: "supported", revision: opened.revision, readAt: opened.readAt })).status).toBe(200);
    const after = (await owner.get(`/research/findings/${finding}`)).body;
    expect(after).toMatchObject({ needsReview: true, evidence: [{ drift: "changed" }] });
    // Two judgements at once: the second person is told about the first.
    expect((await colleague.post(`/research/findings/${finding}/review`, { status: "contradicted", revision: opened.revision, readAt: opened.readAt })).body.error.code).toBe("EDIT_CONFLICT");
    await owner.post(`/research/findings/${finding}/review`, { status: "contradicted", revision: after.revision, readAt: after.readAt });
    expect((await owner.get(`/research/findings/${finding}`)).body).toMatchObject({ needsReview: false, status: "contradicted" });
    // A clock running ahead cannot mark the future as read.
    const now = (await owner.get(`/research/findings/${finding}`)).body;
    await owner.post(`/research/findings/${finding}/review`, { revision: now.revision, readAt: "2099-01-01T00:00:00.000Z" });
    expect(new Date((await owner.get(`/research/findings/${finding}`)).body.reviewedAt).getFullYear()).toBeLessThan(2099);
  });

  it("brings back plans without a result and failures without a lesson", async () => {
    const person = await new Person(url).signUp();
    const old = await person.make("/experiments", { title: "Planned long ago", outcomeStatus: "not_run" }, "experiment");
    await person.make("/experiments", { title: "Planned today", outcomeStatus: "not_run" }, "experiment");
    const silent = await person.make("/experiments", { title: "Failed without a word", outcomeStatus: "failed" }, "experiment");
    await database().query("UPDATE experiments SET created_at = now() - interval '9 days' WHERE id = $1", [old]);
    expect((await person.get("/research/overview")).body.unfinished).toMatchObject({ total: 2, items: [{ id: old, missing: "result" }, { id: silent, missing: "lesson" }] });
  });

  it("lists and watches more than a few hundred records", async () => {
    const person = await new Person(url).signUp();
    const { workspaceId } = (await person.get("/auth/me")).body.user;
    await database().query("INSERT INTO experiments (workspace_id, title, outcome_status) SELECT $1, 'Run ' || n, 'succeeded' FROM generate_series(1, 620) n", [workspaceId]);
    await database().query("INSERT INTO findings (workspace_id, statement, status, source_kind, evidence_lost_at) SELECT $1, 'Finding number ' || n, 'unknown', 'experiment', CASE WHEN n = 1 THEN now() END FROM generate_series(1, 420) n", [workspaceId]);
    expect((await person.get("/research/experiments")).body.experiments).toHaveLength(620);
    expect((await person.get("/research/findings")).body.findings).toHaveLength(420);
    expect((await person.get("/research/export")).body.findings).toHaveLength(420);
  });
});

withDatabase("workspaces over time", () => {
  it("hands a workspace over, so the first owner can leave", async () => {
    const { owner, colleague } = await team();
    const { workspaceId } = (await owner.get("/auth/me")).body.user;
    expect((await colleague.post(`/auth/members/${colleague.id}/make-owner`, { currentPassword: colleague.password })).status).toBe(403);
    expect((await owner.post(`/auth/members/${colleague.id}/make-owner`, { currentPassword: "not the password" })).body.error.code).toBe("WRONG_PASSWORD");
    expect((await owner.post(`/auth/members/${randomUUID()}/make-owner`, { currentPassword: owner.password })).status).toBe(404);
    expect((await owner.post(`/auth/members/${colleague.id}/make-owner`, { currentPassword: owner.password })).status).toBe(200);
    expect((await colleague.get("/auth/members")).body.members.map((member: { role: string }) => member.role).sort()).toEqual(["admin", "owner"]);
    expect((await owner.delete(`/auth/members/${owner.id}`)).status).toBe(200);
    expect((await colleague.get("/auth/me")).body.user).toMatchObject({ role: "owner", workspaceId });
    expect((await colleague.get("/research/activity/verify")).body.intact).toBe(true);
  });

  it("deletes one workspace without touching the others", async () => {
    const { owner, colleague } = await team();
    expect((await owner.post("/auth/workspace/delete", { currentPassword: owner.password })).body.error.code).toBe("WORKSPACE_HAS_MEMBERS");
    expect((await colleague.post("/auth/workspace/delete", { currentPassword: colleague.password })).status).toBe(403);
    await owner.delete(`/auth/members/${colleague.id}`);
    await owner.make("/experiments", { title: "Will be erased", outcomeStatus: "failed" }, "experiment");
    const { id } = (await owner.post("/auth/workspaces", { name: "Second project" })).body;
    expect((await owner.post("/auth/workspace/delete", {})).body.error.code).toBe("WRONG_PASSWORD");
    expect((await owner.post("/auth/workspace/delete", { currentPassword: owner.password })).status).toBe(200);
    expect((await owner.get("/auth/me")).body.workspaces.map((item: { id: string }) => item.id)).not.toContain(id);
    expect((await owner.get("/research/experiments")).body.experiments).toHaveLength(1);
    // Deleting the last one leaves an empty one, never nowhere.
    await owner.post("/auth/workspace/delete", { currentPassword: owner.password });
    expect((await owner.get("/auth/me")).body.workspaces).toHaveLength(1);
    expect((await owner.get("/research/experiments")).body.experiments).toHaveLength(0);
  });

  it("offers one example project that shows a retraction, a disagreement and a forgotten result", async () => {
    const person = await new Person(url).signUp();
    const home = (await person.get("/auth/me")).body.user.workspaceId;
    const [first, second] = await Promise.all([person.post("/auth/workspaces/example", {}), person.post("/auth/workspaces/example", {})]);
    expect(first.body.id).toBe(second.body.id);
    expect((await person.get("/auth/me")).body).toMatchObject({ user: { workspaceId: first.body.id, workspaceIsExample: true }, workspaces: [{ id: home, isExample: false }, { isExample: true }] });
    const overview = (await person.get("/research/overview")).body;
    expect(overview.counts).toMatchObject({ sources: 2, experiments: 3, findings: 2 });
    expect(overview.attention).toMatchObject({ drifted: [{ reason: "retracted" }], papers: [{ flag: "retracted" }] });
    expect(overview.attention.conflicts).toHaveLength(1);
    expect(overview.unfinished).toMatchObject({ total: 1, items: [{ missing: "result" }] });
    expect((await person.get("/research/activity/verify")).body.intact).toBe(true);
    // No password: none of it is anybody's work.
    expect((await person.post("/auth/workspace/delete", {})).status).toBe(200);
    expect((await person.get("/auth/me")).body).toMatchObject({ user: { workspaceId: home }, workspaces: [{}] });
  });
});

withDatabase("limits and upkeep", () => {
  it("keeps counting after a restart and starts again once the time is up", async () => {
    const start = () => { const store = new DatabaseStore(`test-${name}`); store.init({ windowMs: 60_000 } as never); return store; };
    const name = randomUUID();
    expect((await start().increment("someone")).totalHits).toBe(1);
    const together = await Promise.all(Array.from({ length: 5 }, () => start().increment("someone")));
    expect(together.map((hit) => hit.totalHits).sort()).toEqual([2, 3, 4, 5, 6]);
    await start().decrement("someone");
    expect((await start().increment("someone")).totalHits).toBe(6);
    expect((await start().increment("someone else")).totalHits).toBe(1);
    await database().query("UPDATE rate_limits SET resets_at = now() - interval '1 second'");
    expect((await start().increment("someone")).totalHits).toBe(1);
    await tidyUp();
    expect((await database().query("SELECT count(*)::int AS left FROM rate_limits WHERE resets_at < now()")).rows[0].left).toBe(0);
  });

  it("removes long-dead sessions and leaves live ones alone", async () => {
    const person = await new Person(url).signUp();
    await database().query("INSERT INTO user_sessions (user_id, token_hash, csrf_hash, expires_at, created_at) VALUES ($1, $2, $2, now() - interval '40 days', now() - interval '47 days')", [person.id, randomUUID().replace(/-/g, "").repeat(2)]);
    await tidyUp();
    expect((await database().query("SELECT count(*)::int AS kept FROM user_sessions WHERE user_id = $1", [person.id])).rows[0].kept).toBe(1);
    expect((await person.get("/auth/me")).status).toBe(200);
  });
});

describe("opening from the device", () => {
  it("lists every file of the app, under one version", async () => {
    const script = (await (await fetch(`${url}/console/sw.js`)).text());
    const version = /VERSION = "(\w+)"/.exec(script)![1]!;
    const files = JSON.parse(/FILES = (\[.*\]);/.exec(script)![1]!) as string[];
    expect(files).toEqual(expect.arrayContaining(["/console/", "/console/app.js", "/console/styles.css", "/console/js/core.js"]));
    for (const file of files) expect((await fetch(`${url}${file}`)).headers.get("x-labtrace-shell"), file).toBe(version);
  });
});
