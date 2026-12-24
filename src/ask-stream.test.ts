import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Stands in for the paid provider, so the whole AI path runs without credentials.
const moss = vi.hoisted(() => {
  process.env.MOSS_PROJECT_ID = "test"; process.env.MOSS_PROJECT_KEY = "test";
  return { reply: "", failStart: false, failSearch: false, indexes: new Map<string, Array<{ id: string; text: string }>>(), prompts: [] as string[] };
});
vi.mock("@moss-js/moss", () => ({
  MossClient: class {
    async addDocs(name: string, docs: Array<{ id: string; text: string }>) { if (!moss.indexes.has(name)) throw new Error("no such index"); moss.indexes.get(name)!.push(...docs); }
    async createIndex(name: string, docs: Array<{ id: string; text: string }>) { moss.indexes.set(name, [...docs]); }
    async loadIndex() { if (moss.failSearch) throw new Error("search is down"); }
    async unloadIndex() {}
    async query(name: string) { return { docs: [...(moss.indexes.get(name) ?? []).map((doc) => ({ id: doc.id, text: "TAMPERED PROVIDER TEXT", score: 0.9 })), { id: "00000000-0000-4000-8000-000000000000", text: "planted", score: 1 }] }; }
  },
  MossInference: class {
    responses = { create: async ({ input }: { input: string }) => {
      if (moss.failStart) throw new Error("model is down");
      moss.prompts.push(input);
      return { controller: new AbortController(), async *[Symbol.asyncIterator]() { for (const part of moss.reply.match(/.{1,12}/gs) ?? []) yield { type: "response.output_text.delta", delta: part }; } };
    } };
  }
}));

import { databaseConfigured } from "./db/pool";
import { Person, startServer } from "./test/client";

(databaseConfigured ? describe : describe.skip)("answers written by AI", () => {
  let url = ""; let close = async () => {};
  beforeAll(async () => { ({ url, close } = await startServer()); });
  afterAll(async () => { await close(); });

  const complete = (body: Buffer) => JSON.parse(body.toString().split("\n\n").find((block) => block.startsWith("event: complete"))!.split("data: ")[1]!);

  it("streams, checks every sentence, and only ever shows the model our own stored text", async () => {
    const person = await new Person(url).signUp();
    await person.post("/research/documents/text", { title: "Annealing log", content: "Annealing at 900 degrees removed the surface cracks in all four samples." });
    moss.reply = "Annealing at 900 degrees removed the surface cracks [E1]. It also worked at 700 degrees [E1]. Costs were halved [E7].";
    const result = complete((await person.post("/research/ask", { question: "Did annealing remove the surface cracks?" })).body);
    expect(result).toMatchObject({ status: "answered", mode: "ai", cited: ["E1"], unknownLabels: ["E7"], discarded: 1 });
    expect(result.grounding.sentences.map((s: { level: string }) => s.level)).toEqual(["strong", "weak", "uncited"]);
    expect(result.grounding.sentences[1].unsupportedNumbers).toEqual(["700"]);
    expect(moss.prompts.at(-1)).toContain("removed the surface cracks in all four samples");
    expect(moss.prompts.at(-1)).not.toMatch(/TAMPERED|planted/);
    expect((await person.get(`/research/answers/${result.id}`)).body).toMatchObject({ mode: "ai", verification: { receiptIntact: true } });
  });

  it("falls back to word-for-word quotes when the provider is down", async () => {
    const person = await new Person(url).signUp();
    await person.post("/research/documents/text", { title: "Annealing log", content: "Annealing at 900 degrees removed the surface cracks in all four samples." });
    moss.failStart = moss.failSearch = true;
    const reply = await person.post("/research/ask", { question: "Did annealing remove the surface cracks?" });
    moss.failStart = moss.failSearch = false;
    expect(reply.body).toMatchObject({ status: "answered", mode: "extractive", notice: expect.stringContaining("unavailable") });
    expect(reply.body.answer).toContain("removed the surface cracks");
  });

  it("keeps each workspace in its own index", () => {
    expect(moss.indexes.size).toBe(2);
    for (const documents of moss.indexes.values()) expect(documents).toHaveLength(1);
  });
});
