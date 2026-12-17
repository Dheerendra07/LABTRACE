import { describe, expect, it } from "vitest";
import type { RetrievedDocument } from "../services/moss";
import { reciprocalRankFuse } from "./retrieval";

const mossDocs: RetrievedDocument[] = [
  {
    id: "paper-v1-chunk",
    text: "Potentially stale Moss copy of a source passage.",
    score: 0.99,
    metadata: { title: "Unverified provider title", source_version: "1" }
  },
  {
    id: "moss-only",
    text: "A Moss-only passage.",
    score: 0.72,
    metadata: { source_type: "uploaded_pdf" }
  }
];

const databaseDocs: RetrievedDocument[] = [
  {
    id: "paper-v1-chunk",
    text: "Version one evidence.",
    score: 0.12,
    metadata: {
      title: "Canonical research paper",
      source_version: "2",
      provenance_status: "database_verified"
    }
  },
  {
    id: "experiment-1",
    text: "An inconclusive experiment.",
    score: 0.08,
    metadata: { source_type: "experiment_record" }
  }
];

describe("reciprocal rank fusion", () => {
  it("promotes evidence ranked highly by both retrieval sources", () => {
    const fused = reciprocalRankFuse([
      { name: "moss_hybrid", documents: mossDocs },
      { name: "postgres_full_text", documents: databaseDocs }
    ], 5);

    expect(fused[0]?.id).toBe("paper-v1-chunk");
    expect(fused[0]?.text).toBe("Version one evidence.");
    expect(fused[0]?.score).toBeCloseTo(2 / 61, 6);
    expect(fused[0]?.metadata).toMatchObject({
      title: "Canonical research paper",
      source_version: "2",
      retrieval_sources: "moss_hybrid,postgres_full_text"
    });
  });

  it("preserves single-source evidence and applies the top-k bound", () => {
    const allResults = reciprocalRankFuse([
      { name: "moss_hybrid", documents: mossDocs },
      { name: "postgres_full_text", documents: databaseDocs }
    ], 3);

    expect(allResults).toHaveLength(3);
    expect(allResults.some((item) => item.id === "moss-only")).toBe(true);
    expect(allResults.some((item) => item.id === "experiment-1")).toBe(true);

    const limited = reciprocalRankFuse([
      { name: "moss_hybrid", documents: mossDocs },
      { name: "postgres_full_text", documents: databaseDocs }
    ], 2);
    expect(limited).toHaveLength(2);
  });

  it("returns an empty set for a zero result limit", () => {
    expect(reciprocalRankFuse([
      { name: "empty", documents: mossDocs }
    ], 0)).toEqual([]);
  });
});
