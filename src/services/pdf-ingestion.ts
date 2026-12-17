import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PDFParse } from "pdf-parse";
import { env } from "../config/env";
import type { ResearchDocumentInput } from "./moss";

const MAX_PDF_PAGES = 200;
const MAX_PDF_CHUNKS = 500;
const MAX_CHUNK_CHARS = 2_200;
const CHUNK_OVERLAP_CHARS = 250;

export interface PreparedPdf {
  sourceKey: string;
  versionId: string;
  sha256: string;
  title: string;
  pageCount: number;
  indexedPageCount: number;
  documents: ResearchDocumentInput[];
}

export function splitPageIntoChunks(text: string): string[] {
  const normalized = text.replace(/\r/g, "").replace(/[\t ]+\n/g, "\n").trim();
  if (!normalized) return [];

  const chunks: string[] = [];
  let start = 0;

  while (start < normalized.length) {
    let end = Math.min(start + MAX_CHUNK_CHARS, normalized.length);

    if (end < normalized.length) {
      const boundary = Math.max(
        normalized.lastIndexOf("\n", end),
        normalized.lastIndexOf(". ", end),
        normalized.lastIndexOf(" ", end)
      );
      if (boundary > start + Math.floor(MAX_CHUNK_CHARS * 0.55)) end = boundary + 1;
    }

    const chunk = normalized.slice(start, end).trim();
    if (chunk.length >= 40) chunks.push(chunk);

    if (end >= normalized.length) break;
    start = Math.max(start + 1, end - CHUNK_OVERLAP_CHARS);
  }
  return chunks;
}

export async function preparePdf(
  buffer: Buffer,
  originalName: string
): Promise<PreparedPdf> {
  if (buffer.length < 8 || buffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new Error("The uploaded file does not have a valid PDF header.");
  }

  const sourceKey = randomUUID();
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const versionId = randomUUID();
  const parser = new PDFParse({ data: buffer });

  try {
    const parsed = await parser.getText({ first: MAX_PDF_PAGES });
    if (parsed.total > MAX_PDF_PAGES) {
      throw new Error(`PDF exceeds the ${MAX_PDF_PAGES}-page limit.`);
    }

    const title = originalName.replace(/\.pdf$/i, "").slice(0, 180) || "Untitled research PDF";
    const documents: ResearchDocumentInput[] = [];
    let indexedPageCount = 0;

    for (const page of parsed.pages) {
      const pageChunks = splitPageIntoChunks(page.text);
      if (pageChunks.length > 0) indexedPageCount += 1;

      pageChunks.forEach((text, chunkIndex) => {
        documents.push({
          id: randomUUID(),
          text,
          metadata: {
            title,
            source_key: sourceKey,
            source_sha256: sha256,
            version_id: versionId,
            content_sha256: createHash("sha256").update(text).digest("hex"),
            original_file_name: originalName.slice(0, 240),
            page: String(page.num),
            page_count: String(parsed.total),
            chunk_index: String(chunkIndex),
            source_type: "uploaded_pdf"
          }
        });
      });
    }

    if (documents.length > MAX_PDF_CHUNKS) {
      throw new Error(`PDF produced more than ${MAX_PDF_CHUNKS} chunks; split the source into smaller files.`);
    }

    if (documents.length === 0) {
      throw new Error("No selectable text was found. Scanned/image-only PDFs need OCR, which is not enabled in this version.");
    }

    return {
      sourceKey,
      versionId,
      sha256,
      title,
      pageCount: parsed.total,
      indexedPageCount,
      documents
    };
  } finally {
    await parser.destroy();
  }
}

function sourcePath(sourceKey: string): string {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(sourceKey)) throw new Error("Invalid source identifier.");
  return resolve(env.UPLOAD_DIR, `${sourceKey}.pdf`);
}

export async function persistOriginalPdf(sourceKey: string, buffer: Buffer): Promise<void> {
  await mkdir(resolve(env.UPLOAD_DIR), { recursive: true });
  await writeFile(sourcePath(sourceKey), buffer, { flag: "wx", mode: 0o600 });
}

export async function removeOriginalPdf(sourceKey: string): Promise<void> {
  await rm(sourcePath(sourceKey), { force: true });
}

export function getOriginalPdfPath(sourceKey: string): string {
  return sourcePath(sourceKey);
}
