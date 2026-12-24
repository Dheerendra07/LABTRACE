import { inflateRawSync } from "node:zlib";
import { PDFParse } from "pdf-parse";
import { AppError } from "../lib/http";
import { plainText } from "../research/references";
import { parseSlot } from "./pdf-ingestion";

const MAX_PAGES = 600;
const PAGES_AT_ONCE = 30;
const MAX_XML = 30 * 1024 * 1024;
const TIME_LIMIT_MS = 90_000;

/**
 * Drops running headers, footers and page numbers. They land in the middle of
 * references, and a journal's footer often carries the DOI of the wrong paper.
 */
export function withoutRunningLines(pages: string[]): string {
  const edge = 3;
  const same = (line: string) => line.replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
  const split = pages.map((page) => page.split("\n").filter((line) => line.trim() && !/^\s*(?:page\s*)?\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?\s*$/i.test(line)));
  const seen = new Map<string, number>();
  for (const lines of split) for (const line of new Set([...lines.slice(0, edge), ...lines.slice(-edge)].map(same))) seen.set(line, (seen.get(line) ?? 0) + 1);
  const often = Math.max(3, pages.length * 0.2);
  return split.map((lines) => lines.filter((line, index) => (index >= edge && index < lines.length - edge) || (seen.get(same(line)) ?? 0) < often).join("\n")).join("\n");
}

async function readPdf(buffer: Buffer, signal?: AbortSignal): Promise<string> {
  return parseSlot(async () => {
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
    const until = Date.now() + TIME_LIMIT_MS;
    try {
      const pages: string[] = [];
      // A few pages at a time, so a long thesis doesn't fill the server's memory.
      for (let first = 1, total = 1; first <= total; first += PAGES_AT_ONCE) {
        signal?.throwIfAborted();
        if (Date.now() > until) throw new AppError(422, "PDF_TOO_SLOW", "This PDF takes too long to read here. Try just the pages with the references.");
        const part = await parser.getText({ partial: Array.from({ length: PAGES_AT_ONCE }, (_, i) => first + i).filter((page) => first === 1 || page <= total) }).catch((error: Error) => {
          throw new AppError(422, "PDF_UNREADABLE", /password/i.test(`${error.name} ${error.message}`) ? "This PDF is password-protected. Choose an unlocked copy." : "This PDF is damaged and could not be read.");
        });
        total = part.total;
        if (total > MAX_PAGES) throw new AppError(422, "PDF_TOO_LONG", `This PDF has ${total} pages. The limit is ${MAX_PAGES}. Try just the pages with the references.`);
        pages.push(...part.pages.map((page) => page.text));
      }
      const text = withoutRunningLines(pages);
      if (text.replace(/\s/g, "").length < 40) throw new AppError(422, "PDF_HAS_NO_TEXT", "No selectable text was found. This looks like a scan. Paste the reference list instead.");
      return text;
    } finally { await parser.destroy(); }
  });
}

/** The parts of a Word file that can hold references. A .docx is a zip of XML files. */
function readDocx(buffer: Buffer): string {
  const damaged = () => new AppError(422, "DOCX_UNREADABLE", "This Word file could not be read. Save it again as .docx, or paste the reference list.");
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw damaged();
  let text = ""; let room = MAX_XML;
  try {
    let at = buffer.readUInt32LE(end + 16);
    for (let left = buffer.readUInt16LE(end + 10); left > 0; left -= 1) {
      if (buffer.readUInt32LE(at) !== 0x02014b50) throw damaged();
      const method = buffer.readUInt16LE(at + 10); const size = buffer.readUInt32LE(at + 20);
      const nameLength = buffer.readUInt16LE(at + 28); const start = buffer.readUInt32LE(at + 42);
      const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
      at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
      if (!/^word\/(?:document|footnotes|endnotes)\.xml$/.test(name)) continue;
      const from = start + 30 + buffer.readUInt16LE(start + 26) + buffer.readUInt16LE(start + 28);
      const packed = buffer.subarray(from, from + size);
      const xml = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: room });
      room -= xml.length;
      const part = xml.toString("utf8")
        // Deleted text, and the hidden instructions reference managers leave behind.
        .replace(/<w:(?:instrText|delText)\b[^>]*>[\s\S]*?<\/w:(?:instrText|delText)>/g, "")
        .replace(/<w:tab\/>/g, " ").replace(/<w:(?:br|cr)\b[^>]*\/>/g, " ").replace(/<\/w:p>/g, "\n").replace(/<w:p\b[^>]*\/>/g, "\n").replace(/<[^>]+>/g, "");
      text += `${part.split("\n").map(plainText).join("\n")}\n`;
    }
  } catch (error) { throw error instanceof AppError ? error : damaged(); }
  if (!text.trim()) throw damaged();
  return text;
}

function decode(buffer: Buffer): string {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder("utf-16le").decode(buffer);
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder("utf-16be").decode(buffer);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buffer); } catch { return new TextDecoder("windows-1252").decode(buffer); }
}

/** Text of a file someone wants checked. Nothing is stored. */
export async function readManuscript(buffer: Buffer, signal?: AbortSignal): Promise<{ text: string; manuscript: boolean }> {
  if (buffer.subarray(0, 5).toString("latin1") === "%PDF-") return { text: await readPdf(buffer, signal), manuscript: true };
  if (buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return { text: readDocx(buffer), manuscript: true };
  if (buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) throw new AppError(422, "OLD_WORD_FILE", "This is an older .doc file. Save it as .docx or PDF, or paste the reference list.");
  const text = decode(buffer);
  // eslint-disable-next-line no-control-regex
  if ((text.slice(0, 4_000).match(/[\u0000-\u0008]/g)?.length ?? 0) > 5) throw new AppError(422, "UNKNOWN_FILE", "That kind of file can’t be read. Use PDF, Word (.docx), .bib, .ris or plain text.");
  if (text.length > 4 * 1024 * 1024) throw new AppError(413, "TEXT_TOO_LONG", "That file is too long. Split it into parts.");
  return { text, manuscript: false };
}
