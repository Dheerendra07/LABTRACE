import { PDFParse } from "pdf-parse";
import { AppError } from "../lib/http";
import { cleanText, sha256 } from "../lib/text";

const MAX_PDF_PAGES = 200;
const MAX_PDF_CHUNKS = 500;
const MAX_CHUNK_CHARS = 2_200;
const CHUNK_OVERLAP_CHARS = 250;

const MAX_TEXT_CHARS = 400_000;

export interface PreparedPassage { text: string; page: number | null; sha256: string }

export interface PreparedSource {
  title: string;
  mimeType: "application/pdf" | "text/plain";
  original: Buffer;
  sha256: string;
  pageCount: number | null;
  /** Pages with readable text; a scan inside a paper shows up as a gap here. */
  readablePages: number | null;
  passages: PreparedPassage[];
}

export function splitPageIntoChunks(text: string, minimumLength = 40): string[] {
  const normalized = cleanText(text).replace(/[\t ]+\n/g, "\n").trim();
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
    if (chunk.length >= minimumLength) chunks.push(chunk);

    if (end >= normalized.length) break;
    start = Math.max(start + 1, end - CHUNK_OVERLAP_CHARS);
  }
  return chunks;
}

const passage = (text: string, page: number | null): PreparedPassage => ({ text, page, sha256: sha256(text) });

/** Uses the title inside the PDF when it looks like a real one. */
function chooseTitle(embedded: unknown, fileName: string): string {
  const candidate = typeof embedded === "string" ? cleanText(embedded).replace(/\s+/g, " ").trim() : "";
  const usable = candidate.length >= 8 && /\s/.test(candidate) && !/^(?:microsoft word|untitled|slide \d|layout \d)|\.(?:docx?|tex|dvi|indd)$/i.test(candidate);
  return (usable ? candidate : cleanText(fileName).replace(/\.pdf$/i, "").replace(/[_]+/g, " ").trim()).slice(0, 240) || "Untitled paper";
}

// Parsing is memory-heavy; a small server handles one or two at a time safely.
const MAX_PARALLEL_PARSES = 2;
let running = 0;
const queue: Array<() => void> = [];
export async function parseSlot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_PARALLEL_PARSES) {
    if (queue.length >= 10) throw new AppError(503, "BUSY", "Several papers are being read right now. Try again in a minute.");
    await new Promise<void>((resolve) => queue.push(resolve));
  } else running += 1;
  try {
    return await work();
  } finally {
    const next = queue.shift();
    if (next) next(); else running -= 1;
  }
}

export async function preparePdf(buffer: Buffer, originalName: string): Promise<PreparedSource> {
  if (buffer.length < 8 || buffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new AppError(422, "INVALID_PDF", "That file is not a valid PDF (its PDF header is missing).");
  }
  return parseSlot(async () => {
    // The parser takes ownership of the bytes it is given, so hand it a copy.
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
    try {
      const parsed = await parser.getText({ first: MAX_PDF_PAGES }).catch((error: Error) => {
        const locked = /password/i.test(`${error.name} ${error.message}`);
        throw new AppError(422, "PDF_UNREADABLE", locked ? "This PDF is password-protected. Upload an unlocked copy." : "This PDF is damaged and could not be read.");
      });
      if (parsed.total > MAX_PDF_PAGES) throw new AppError(422, "PDF_TOO_LONG", `This PDF has ${parsed.total} pages. The limit is ${MAX_PDF_PAGES}.`);
      const info = await parser.getInfo().then((result) => result.info as { Title?: unknown } | undefined).catch(() => undefined);

      const passages: PreparedPassage[] = [];
      let readablePages = 0;
      for (const page of parsed.pages) {
        const chunks = splitPageIntoChunks(page.text);
        if (chunks.length) readablePages += 1;
        passages.push(...chunks.map((text) => passage(text, page.num)));
      }
      if (passages.length > MAX_PDF_CHUNKS) throw new AppError(422, "PDF_TOO_DENSE", "This PDF has too much text for one source. Split it into parts.");
      if (!passages.length) throw new AppError(422, "PDF_HAS_NO_TEXT", "No selectable text was found. This looks like a scan, and scans are not supported yet.");
      return {
        title: chooseTitle(info?.Title, originalName), mimeType: "application/pdf" as const, original: buffer, sha256: sha256(buffer),
        pageCount: parsed.total, readablePages, passages
      };
    } finally {
      await parser.destroy();
    }
  });
}

/** Lab notes, protocols or pasted text, kept with the same provenance as a paper. */
export function prepareText(title: string, content: string): PreparedSource {
  const text = cleanText(content).trim();
  if (text.length > MAX_TEXT_CHARS) throw new AppError(413, "TEXT_TOO_LONG", "That note is too long. Split it into parts.");
  const original = Buffer.from(text, "utf8");
  return {
    title: cleanText(title).trim().slice(0, 240), mimeType: "text/plain", original, sha256: sha256(original), pageCount: null, readablePages: null,
    passages: splitPageIntoChunks(text, 1).map((chunk) => passage(chunk, null))
  };
}
