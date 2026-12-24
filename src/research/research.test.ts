import { describe, expect, it } from "vitest";
import { cleanText, splitSentences } from "../lib/text";
import { preparePdf, splitPageIntoChunks } from "../services/pdf-ingestion";
import { makePdf } from "../test/client";
import { comparePassage } from "./drift";
import { buildCitationReferences, checkGrounding, extractKnownCitations, receiptDigest, unknownCitationLabels } from "./evidence";
import { reciprocalRankFuse } from "./retrieval";
import { asWritten } from "./similarity";
import type { RankedEvidence } from "./types";

const evidence: RankedEvidence[] = [
  { id: "a", sourceType: "uploaded_pdf", title: "Paper A", text: "Dropout of 0.5 reduced validation loss from 2.31 to 2.08 on the small corpus.", contentSha256: "x", page: 3, version: 2, relevance: 0.8, channels: [], recordedAt: "" },
  { id: "b", sourceType: "experiment_record", title: "Run B", text: "Weight decay had no measurable effect in our own runs.", contentSha256: "y", relevance: 0.5, channels: [], recordedAt: "" }
];
const references = buildCitationReferences(evidence);

describe("citations", () => {
  it("accepts known labels, including grouped ones, and reports invented ones", () => {
    const answer = "Dropout helped [E1, E2]. Magic helped too [E9].";
    expect(extractKnownCitations(answer, references).map((item) => item.sourceId)).toEqual(["a", "b"]);
    expect(unknownCitationLabels(answer, references)).toEqual(["E9"]);
    expect(references[0]).toMatchObject({ label: "E1", page: 3, version: 2 });
  });
});

describe("answer checking", () => {
  const check = (answer: string) => checkGrounding(answer, references, evidence).sentences.map((item) => [item.level, item.unsupportedNumbers]);
  it("trusts a sentence whose words and numbers are in the cited source", () => {
    expect(check("Dropout of 0.5 reduced validation loss to 2.08 on the small corpus [E1].")).toEqual([["strong", []]]);
    expect(check("Dropout reduced validation loss on the small corpus. [E1] Weight decay had no measurable effect. [E2]")).toEqual([["strong", []], ["strong", []]]);
  });
  it("catches a changed number, an unrelated citation and a missing citation", () => {
    expect(check("Dropout of 0.5 reduced validation loss to 1.08 on the small corpus [E1].")).toEqual([["weak", ["1.08"]]]);
    expect(check("Larger batches accelerate transformer convergence dramatically [E2].")).toEqual([["weak", []]]);
    expect(check("Dropout reduced validation loss on the small corpus.")).toEqual([["uncited", []]]);
  });
  it("keeps every sentence, and does not flag an honest 'not in the sources'", () => {
    const { sentences } = checkGrounding("The sources do not say why.\n\nYes. Dropout reduced validation loss on the small corpus [E1].", references, evidence);
    expect(sentences.map((item) => [item.level, item.paragraph])).toEqual([["neutral", 0], ["neutral", 1], ["strong", 1]]);
  });
  it("makes the receipt depend on question, answer and evidence", () => {
    const base = { question: "q", answer: "a", mode: "ai", model: null, evidence: references };
    const digests = [base, { ...base, answer: "b" }, { ...base, question: "r" }, { ...base, evidence: references.slice(1) }].map(receiptDigest);
    expect(new Set(digests).size).toBe(4);
    expect(receiptDigest(JSON.parse(JSON.stringify(base)))).toBe(digests[0]);
  });
});

describe("drift between versions", () => {
  const passage = "Dropout of 0.5 reduced validation loss to 2.08. Weight decay had no measurable effect here. All runs used three random seeds.";
  it("ignores layout changes but notices changed or missing sentences", () => {
    expect(comparePassage(passage, `Intro.\n${passage.replace(/ /g, "  ")}\nOutro.`).state).toBe("carried_over");
    expect(comparePassage(passage, passage.replace("2.08", "2.19"))).toMatchObject({ state: "reworded", missing: ["Dropout of 0.5 reduced validation loss to 2.08."] });
    expect(comparePassage(passage, "This paper has been withdrawn by the authors.").state).toBe("removed");
  });
});

describe("combining result lists", () => {
  it("promotes agreement between lists and respects the limit", () => {
    const fused = reciprocalRankFuse([{ name: "text", ids: ["a", "b"] }, { name: "meaning", ids: ["b", "c"] }], 2);
    expect(fused.map((item) => item.id)).toEqual(["b", "a"]);
    expect(fused[0]!.channels).toEqual(["text", "meaning"]);
    expect(reciprocalRankFuse([{ name: "text", ids: ["a"] }], 0)).toEqual([]);
  });
});

describe("reading sources", () => {
  it("removes characters the database cannot store without losing text", () => {
    expect(cleanText("a\u0000b\r\nc\ud800d")).toBe("ab\nc\ufffdd");
  });
  it("splits sentences without breaking decimals", () => {
    expect(splitSentences("Loss fell to 2.08 overall. We stopped\nthere.")).toEqual(["Loss fell to 2.08 overall.", "We stopped there."]);
  });
  it("keeps all text across passages", () => {
    const words = Array.from({ length: 1500 }, (_, i) => `word${i}`);
    const chunks = splitPageIntoChunks(words.join(" "));
    expect(chunks.length).toBeGreaterThan(3);
    expect(Math.max(...chunks.map((chunk) => chunk.length))).toBeLessThanOrEqual(2_200);
    expect(words.filter((word) => !chunks.some((chunk) => chunk.split(" ").includes(word)))).toEqual([]);
    expect(splitPageIntoChunks("  \n ")).toEqual([]);
  });
  it("reads pages and prefers a real embedded title over the file name", async () => {
    const page = "A readable page about retrieval quality with enough words in it.";
    expect(await preparePdf(makePdf([page], "Retrieval Quality at Scale"), "x.pdf")).toMatchObject({ title: "Retrieval Quality at Scale", pageCount: 1, passages: [{ page: 1 }] });
    expect((await preparePdf(makePdf([page], "Microsoft Word - draft.docx"), "My_paper.pdf")).title).toBe("My paper");
  });
  it("explains why a file cannot be used", async () => {
    await expect(preparePdf(Buffer.from("plain text file"), "a.pdf")).rejects.toMatchObject({ status: 422, code: "INVALID_PDF" });
    await expect(preparePdf(makePdf([""]), "scan.pdf")).rejects.toMatchObject({ code: "PDF_HAS_NO_TEXT" });
  });
});

describe("naming what two records share", () => {
  it("shows whole words, never the search engine's stems", () => {
    expect(asWritten(["twenti", "minut", "nap"], "Twenty minute nap before a word test", null)).toEqual(["twenty", "minute", "nap"]);
  });
  it("leaves out what it cannot place", () => {
    expect(asWritten(["zzz", "recal"], "Coffee and recall")).toEqual(["recall"]);
  });
});
