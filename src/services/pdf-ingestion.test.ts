import { describe, expect, it } from "vitest";
import { preparePdf, splitPageIntoChunks } from "./pdf-ingestion";

function makeMinimalPdf(content: string): Buffer {
  const escaped = content.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream, "ascii")} >>\\nstream\\n${stream}\\nendstream`
  ];
  let pdf = "%PDF-1.4\\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += `${index + 1} 0 obj\\n${object}\\nendobj\\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\\n0 ${objects.length + 1}\\n0000000000 65535 f \\n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \\n`;
  }
  pdf += `trailer\\n<< /Size ${objects.length + 1} /Root 1 0 R >>\\nstartxref\\n${xrefOffset}\\n%%EOF`;
  return Buffer.from(pdf, "ascii");
}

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

  it("rejects a non-PDF upload before parser execution", async () => {
    await expect(preparePdf(Buffer.from("not a PDF file"), "notes.pdf"))
      .rejects.toThrow("does not have a valid PDF header");
  });

  it("extracts page-aware chunks and stable provenance from a minimal PDF", async () => {
    const originalText = "LABTRACE synthetic parser fixture: retrieval experiments must preserve page provenance.";
    const result = await preparePdf(makeMinimalPdf(originalText), "fixture.pdf");
    expect(result.pageCount).toBe(1);
    expect(result.indexedPageCount).toBe(1);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0]?.text).toContain("LABTRACE synthetic parser fixture");
    expect(result.documents[0]?.metadata).toMatchObject({
      title: "fixture",
      source_key: result.sourceKey,
      version_id: result.versionId,
      page: "1",
      source_type: "uploaded_pdf"
    });
    expect(result.documents[0]?.id).toMatch(/^[0-9a-f-]{36}$/i);
  });
});
