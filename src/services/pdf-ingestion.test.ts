import { describe, expect, it } from "vitest";
import { splitPageIntoChunks } from "./pdf-ingestion";

describe("PDF page chunking", () => {
  it("returns no chunks for blank pages", () => {
    expect(splitPageIntoChunks("  \n \t ")).toEqual([]);
  });

  it("keeps useful text and limits chunk length", () => {
    const text = Array.from({ length: 180 }, (_, i) =>
      `Sentence number ${i} describes an AI research method and its measured outcome.`
    ).join(" ");
    const chunks = splitPageIntoChunks(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 2_201)).toBe(true);
    expect(chunks.every((chunk) => chunk.length > 40)).toBe(true);
  });

  it("preserves text across overlapping chunk boundaries", () => {
    const text = "A".repeat(1_500) + " " + "B".repeat(1_500);
    const chunks = splitPageIntoChunks(text);
    expect(chunks.join(" ").includes("A".repeat(300))).toBe(true);
    expect(chunks.some((chunk) => chunk.includes("B".repeat(300)))).toBe(true);
  });
});
