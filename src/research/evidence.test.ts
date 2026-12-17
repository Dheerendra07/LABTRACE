import { describe, expect, it } from "vitest";
import {
  buildCitationReferences,
  extractKnownCitations,
  unknownCitationLabels
} from "./evidence";
import type { RetrievedDocument } from "../services/moss";

const docs: RetrievedDocument[] = [
  { id: "paper-1-p4", text: "A result.", score: 0.92, metadata: { title: "Paper One", page: "4", source_version: "2", source_document_id: "doc-123", original_file_name: "paper.pdf", source_key: "source-uuid" } },
  { id: "exp-7", text: "An inconclusive experiment.", score: 0.81, metadata: { title: "Experiment 7" } }
];

describe("evidence citation validation", () => {
  it("maps generated labels to retrieved source identifiers", () => {
    const refs = buildCitationReferences(docs);
    expect(extractKnownCitations("The paper reports this [E1].", refs)).toEqual([refs[0]]);
  });

  it("does not accept unknown model-invented citation labels", () => {
    const refs = buildCitationReferences(docs);
    expect(extractKnownCitations("Claim [E9].", refs)).toEqual([]);
    expect(unknownCitationLabels("Claim [E9] and [E2].", refs)).toEqual(["E9"]);
  });

  it("preserves source title and page provenance", () => {
    const refs = buildCitationReferences(docs);
    expect(refs[0]).toMatchObject({ sourceId: "paper-1-p4", title: "Paper One", page: "4", version: "2", documentId: "doc-123", originalFileName: "paper.pdf", sourceKey: "source-uuid", downloadPath: "/api/v1/research/source/source-uuid" });
  });
});
