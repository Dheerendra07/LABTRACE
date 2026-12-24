import { cleanText } from "../lib/text";

/** What identifies a paper, whether or not its text is in the library. */
export interface Reference {
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  abstract: string | null;
}

/** Accepts a DOI, a doi.org link, or an arXiv id or link. Returns it lower-cased, or null. */
export function normaliseDoi(value: string): string | null {
  let text = value.trim();
  try { text = decodeURIComponent(text); } catch { /* a stray % is part of the text */ }
  const arxiv = /^(?:https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf|html)\/|arxiv:\s*)?((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7}))(?:v\d+)?(?:\.pdf)?$/i.exec(text);
  if (arxiv) return `10.48550/arxiv.${arxiv[1]!.toLowerCase()}`;
  const doi = /(?:^|doi\.org\/|doi:\s*|\/)(10\.\d{4,9}\/[^\s"<>]+)$/i.exec(text)?.[1];
  if (!doi || doi.length > 200) return null;
  return doi.replace(/[.,;]+$/, "").replace(/[?#].*$/, "").toLowerCase();
}

/** DOIs printed in a paper's opening pages, in order. The first is usually its own. */
export function findDois(text: string): string[] {
  const found = [...text.matchAll(/10\.\d{4,9}\/[^\s"<>]{1,300}/gi)].map(([raw]) => {
    // Brackets belong to a DOI only when they are balanced: 10.1016/S0140-6736(97)11096-0
    let doi = raw!.replace(/[.,;:]+$/, "");
    while (/[)\]]$/.test(doi) && (doi.match(/[)\]]/g)?.length ?? 0) > (doi.match(/[([]/g)?.length ?? 0)) doi = doi.slice(0, -1).replace(/[.,;:]+$/, "");
    return doi.toLowerCase();
  });
  const arxiv = [...text.matchAll(/(?:arXiv(?:\s+(?:preprint|e-prints?))?[\s:,]{1,3}(?:(?:19|20)\d{2},\s*)?|\babs\/)(\d{4}\.\d{4,5})(?!\d)/gi)].map((match) => `10.48550/arxiv.${match[1]}`);
  return [...new Set([...found, ...arxiv])];
}

export const squash = (text: string) => text.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const GREEK = Object.fromEntries(Object.entries({ alpha: "α", beta: "βß", gamma: "γ", delta: "δ", epsilon: "ε", zeta: "ζ", eta: "η", theta: "θ", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", phi: "φ", chi: "χ", psi: "ψ", omega: "ω" }).flatMap(([name, letters]) => [...letters].map((letter) => [letter, name])));
/** A title in the form titles are compared in: letters and digits only, with Greek letters spelled out as some sources do. */
export const titleKey = (text: string): string => /[α-ωß]/iu.test(text) ? squash(text.normalize("NFKC").toLowerCase().replace(/[α-ωß]/gu, (letter) => GREEK[letter] ?? letter)) : squash(text);

/** Guards against taking a DOI from the reference list: the title must be printed there too. */
export const titleAppearsIn = (title: string, text: string): boolean => squash(title).length >= 12 && squash(text).includes(squash(title));

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
export function plainText(markup: string): string {
  return cleanText(markup.replace(/<[^>]+>/g, " ").replace(/&(#x?[\da-f]+|\w+);/gi, (whole, name: string) => {
    if (!name.startsWith("#")) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  })).replace(/\s+/g, " ").trim();
}

// Reading ---------------------------------------------------------------------

const ACCENTS: Record<string, string> = { "`": "\u0300", "'": "\u0301", "^": "\u0302", "~": "\u0303", "\"": "\u0308", c: "\u0327", v: "\u030c", "=": "\u0304", ".": "\u0307", u: "\u0306", H: "\u030b", k: "\u0328", r: "\u030a" };
const LETTERS: Record<string, string> = { ss: "ß", o: "ø", O: "Ø", l: "ł", L: "Ł", ae: "æ", AE: "Æ", aa: "å", AA: "Å", i: "ı" };

function fromLatex(value: string): string {
  return value
    .replace(/\\([`'^~"=.])\s*\{?\\?([A-Za-z])\}?/g, (_, accent: string, letter: string) => (letter + ACCENTS[accent]!).normalize("NFC"))
    .replace(/\\([cvuHkr])(?:\s*\{\\?([A-Za-z])\}|\s+([A-Za-z]))/g, (_, accent: string, a?: string, b?: string) => ((a ?? b)! + ACCENTS[accent]!).normalize("NFC"))
    .replace(/\\(ss|ae|AE|aa|AA|[oOlLi])(?![A-Za-z])\s*/g, (_, name: string) => LETTERS[name]!)
    .replace(/\\([&%$#_{}])/g, "$1").replace(/\\[A-Za-z]+\s*/g, "").replace(/[{}]/g, "").replace(/---/g, "—").replace(/--/g, "–").replace(/~/g, " ")
    .replace(/\s+/g, " ").trim();
}

const yearIn = (value: string | undefined): number | null => { const year = Number(/\b(1\d{3}|2[01]\d{2})\b/.exec(value ?? "")?.[1]); return year || null; };
/** "Rao, Asha" and "Asha Rao" are both stored as "Asha Rao". */
const nameOrder = (name: string): string => { const [last, first] = name.split(/\s*,\s*/); return (first ? `${first} ${last}` : name).replace(/\s+/g, " ").trim(); };

function finish(fields: { title?: string; authors: string[]; year?: string; venue?: string; doi?: string; abstract?: string }): Reference {
  return {
    title: cleanText(fields.title ?? "").replace(/\s+/g, " ").replace(/\.$/, "").trim().slice(0, 240),
    authors: fields.authors.map((name) => nameOrder(cleanText(name)).slice(0, 120)).filter((name) => name && !/^others$/i.test(name)).slice(0, 100),
    year: yearIn(fields.year), venue: cleanText(fields.venue ?? "").slice(0, 240) || null,
    doi: fields.doi ? normaliseDoi(fields.doi) : null, abstract: cleanText(fields.abstract ?? "").trim().slice(0, 12_000) || null
  };
}

export function parseBibtex(text: string): Reference[] {
  const entries: Reference[] = [];
  const start = /@(\w+)\s*[{(]/g;
  for (let match = start.exec(text); match; match = start.exec(text)) {
    if (/^(?:string|preamble|comment)$/i.test(match[1]!)) continue;
    const fields = new Map<string, string>();
    let at = text.indexOf(",", start.lastIndex);
    if (at < 0) break;
    for (at += 1; ;) {
      const name = /^[\s,]*([\w-]+)\s*=\s*/.exec(text.slice(at, at + 400));
      if (!name) break;
      at += name[0].length;
      let value = "";
      // Values may be joined with #, and braces nest.
      for (;;) {
        const open = text[at];
        if (open === "{" || open === "\"") {
          let depth = 0; const from = at + 1;
          for (at += 1; at < text.length; at += 1) {
            const char = text[at];
            if (char === "\\") { at += 1; continue; }
            if (open === "{" ? char === "}" && depth === 0 : char === "\"" && depth === 0) break;
            if (char === "{") depth += 1; else if (char === "}") depth -= 1;
          }
          value += text.slice(from, at); at += 1;
        } else {
          const bare = /^[^\s,}#]+/.exec(text.slice(at, at + 200))?.[0] ?? "";
          value += bare; at += bare.length;
        }
        const joined = /^\s*#\s*/.exec(text.slice(at, at + 40));
        if (!joined) break;
        at += joined[0].length;
      }
      fields.set(name[1]!.toLowerCase(), value);
    }
    start.lastIndex = at;
    const get = (...names: string[]) => { const value = names.map((name) => fields.get(name)).find(Boolean); return value ? fromLatex(value) : undefined; };
    const eprint = /arxiv/i.test(`${fields.get("archiveprefix")} ${fields.get("eprinttype")}`) ? `arXiv:${fields.get("eprint")}` : undefined;
    entries.push(finish({
      title: get("title"), authors: (fields.get("author") ?? fields.get("editor") ?? "").split(/\s+and\s+/i).map(fromLatex), year: get("year", "date"),
      venue: get("journal", "journaltitle", "booktitle", "publisher", "school", "institution"), doi: fields.get("doi") ?? eprint, abstract: get("abstract")
    }));
  }
  return entries;
}

export function parseRis(text: string): Reference[] {
  const entries: Reference[] = [];
  let fields = new Map<string, string[]>(); let last = "";
  for (const line of text.split(/\r?\n/)) {
    const tag = /^([A-Z][A-Z0-9])  -\s?(.*)$/.exec(line);
    if (!tag) { if (last && line.trim()) { const values = fields.get(last)!; values[values.length - 1] += ` ${line.trim()}`; } continue; }
    const [, name, value] = tag as unknown as [string, string, string];
    if (name === "TY") { fields = new Map(); last = ""; continue; }
    if (name === "ER") {
      const get = (...names: string[]) => names.map((key) => fields.get(key)?.[0]).find(Boolean);
      entries.push(finish({ title: get("TI", "T1", "CT"), authors: [...(fields.get("AU") ?? []), ...(fields.get("A1") ?? [])], year: get("PY", "Y1", "DA"), venue: get("JO", "JF", "T2", "JA", "PB"), doi: get("DO"), abstract: get("AB", "N2") }));
      fields = new Map(); last = ""; continue;
    }
    fields.set(name, [...(fields.get(name) ?? []), value.trim()]); last = name;
  }
  return entries;
}

/** BibTeX, RIS, or a plain list of DOIs and arXiv ids, whichever this looks like. */
export function parseReferences(text: string): Reference[] {
  if (/^\s*TY  -/m.test(text)) return parseRis(text);
  if (/@\w+\s*[{(]/.test(text)) return parseBibtex(text);
  return text.split(/[\s,;]+/).flatMap((word) => { const doi = normaliseDoi(word); return doi ? [{ title: "", authors: [], year: null, venue: null, doi, abstract: null }] : []; });
}

// Writing ---------------------------------------------------------------------

const surname = (name: string) => name.trim().split(/\s+/).at(-1) ?? name;

/** "Rao, 2024", "Rao and Okafor, 2024", "Rao et al., 2024". */
export function shortCitation(reference: Pick<Reference, "authors" | "year" | "title">): string {
  const { authors, year, title } = reference;
  const who = !authors.length ? title.length > 50 ? `${title.slice(0, 48)}…` : title : authors.length === 1 ? surname(authors[0]!) : authors.length === 2 ? `${surname(authors[0]!)} and ${surname(authors[1]!)}` : `${surname(authors[0]!)} et al.`;
  return `${who}, ${year ?? "n.d."}`;
}

export function fullCitation(reference: Reference): string {
  const end = (text: string) => /[.?!]$/.test(text) ? text : `${text}.`;
  return [reference.authors.length ? end(reference.authors.length > 8 ? `${reference.authors.slice(0, 8).join(", ")} et al` : reference.authors.join(", ")) : "", reference.year && `(${reference.year}).`, end(reference.title), reference.venue && end(reference.venue), reference.doi && `https://doi.org/${reference.doi}`].filter(Boolean).join(" ");
}

/** Every reference gets a different key, so a .bib file always compiles. */
export function toBibtex(references: Array<Reference & { note?: string }>): string {
  const used = new Set<string>();
  const safe = (text: string) => text.replace(/\\/g, "").replace(/[{}]/g, "").replace(/([&%$#_])/g, "\\$1");
  return references.map((item) => {
    const word = item.title.split(/\s+/).find((part) => part.length > 3) ?? "ref";
    const base = `${surname(item.authors[0] ?? "anon")}${item.year ?? ""}${word}`.normalize("NFKD").replace(/[^A-Za-z0-9]/g, "").toLowerCase() || "ref";
    let key = base;
    for (let n = 2; used.has(key); n += 1) key = `${base}${n}`;
    used.add(key);
    const fields: Array<[string, string | null | undefined]> = [["title", `{${safe(item.title)}}`], ["author", safe(item.authors.join(" and "))], ["year", item.year?.toString()], ["journal", item.venue && safe(item.venue)], ["doi", item.doi], ["note", item.note && safe(item.note)]];
    return `@${item.venue ? "article" : "misc"}{${key},\n${fields.filter(([, value]) => value).map(([name, value]) => `  ${name} = {${value}}`).join(",\n")}\n}`;
  }).join("\n\n") + (references.length ? "\n" : "");
}

export function toRis(references: Array<Reference & { note?: string }>): string {
  const line = (tag: string, value: string | number | null | undefined) => value ? [`${tag}  - ${String(value).replace(/\s+/g, " ")}`] : [];
  return references.map((item) => [`TY  - ${item.venue ? "JOUR" : "GEN"}`, ...line("TI", item.title), ...item.authors.flatMap((name) => line("AU", name.includes(" ") ? `${surname(name)}, ${name.trim().split(/\s+/).slice(0, -1).join(" ")}` : name)),
    ...line("PY", item.year), ...line("T2", item.venue), ...line("DO", item.doi), ...line("AB", item.abstract), ...line("N1", item.note), "ER  - "].join("\r\n")).join("\r\n\r\n") + (references.length ? "\r\n" : "");
}
