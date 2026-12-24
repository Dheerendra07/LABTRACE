import { cleanText, sha256 } from "../lib/text";
import { findDois, normaliseDoi, parseBibtex, parseRis, squash, titleKey, type Reference } from "./references";

/** One entry of a reference list, as far as it could be read. */
export interface Citation {
  /** The number printed beside it, if any. */
  label: string | null;
  /** What the author wrote, on one line. */
  text: string;
  /** Known only when the list came from a reference manager. */
  title: string | null;
  /** The same goes for authors. */
  authors: string | null;
  /** Set for someone's own papers: they must be among the authors, in any position. */
  coauthor?: string;
  year: number | null;
  /** Usually one. More when a line break may have cut the DOI: the first that exists is right. */
  dois: string[];
}

export interface Reading {
  citations: Citation[];
  /** The manuscript's own DOI, which is not one of its references. */
  own: string | null;
  /** False when no list was found, only DOIs scattered through the text. References without one are then missing. */
  recognised: boolean;
}

export const MAX_CITATIONS = 1_500;

// DOIs ------------------------------------------------------------------------

/** DOIs in a passage, each with the longer reading a line break may have hidden. */
export function doisIn(text: string): string[][] {
  const readings: string[][] = [];
  for (const match of text.matchAll(/10\.\d{4,9}\/[^\s"<>]{0,300}(?=(?:\n[ \t]{0,40}([^\s"<>]{1,200}))?)/g)) {
    const [first, next] = match;
    // Real ones are short. Whatever runs on for longer is something else.
    const options = findDois(first).filter((doi) => doi.length <= 200);
    // A new entry, an ordinary word or another link is not the rest of a DOI.
    if (next && !/^(?:\[|\(?\d{1,4}[.)\]]*$|https?:|doi|10\.\d{4})/i.test(next) && (/\d/.test(next) || /[.\-/_(]$/.test(first))) options.push(...findDois(first + next).filter((doi) => doi.length <= 200));
    if (options.length) readings.push([...new Set(options)]);
  }
  for (const doi of findDois(text)) if (doi.startsWith("10.48550/") && !readings.some((item) => item.includes(doi))) readings.push([doi]);
  return readings;
}

// Splitting a printed list ------------------------------------------------------

const HEADING = /^\s*(?:(?:chapter\s+)?[\divxl]+[.)]?\s+)?(?:references?(?:\s+cited)?|reference list|list of references|bibliography|works cited|literature(?:\s+cited)?|cited literature)\s*:?\s*$/i;
const AFTER = /^\s*(?:(?:appendix|appendices|annexure)\b.{0,60}|acknowledge?ments?|author contributions?|supplementary (?:material|information).{0,30}|(?:list of )?publications?(?: by the author)?|curriculum vitae|chapter\s+[\divxl]+\b.{0,80}|figure legends?|tables?)\s*:?\s*$/i;
const YEAR = /\b(?:1[6-9]|20)\d{2}[a-z]?\b/;
/** "Rao, A.", "van der Berg, Hanna", "WHO (2019)". */
const AUTHOR = /^\s*(?:(?:[\p{Lu}][\p{L}'’\-]+|(?:van|von|de|der|den|di|da|del|la|le|al|el|bin|ibn)\b)[ \-]?){1,4},\s*(?:\p{Lu}\.|\p{Lu}[\p{L}'’\-]+)|^\s*[\p{Lu}][\p{L}'’\-]+\s+\p{Lu}{1,3}(?:,|\.|\s+\()|^\s*[\p{Lu}][\p{L}.&'’ \-]{1,60}\(\s*(?:1[6-9]|20)\d{2}/u;

const oneLine = (text: string) => text.replace(/(\p{Ll})-\n\s*(?=\p{Ll})/gu, "$1").replace(/\s+/g, " ").trim();

/** How the entries of a list can be marked. One list uses one of these throughout. */
const NUMBERS = [/^\s*\[(\d{1,4})\]\s*(?=\S)/, /^\s*(\d{1,4})[.)](?!\d)\s*(?=\S)/, /^\s*\((\d{1,4})\)\s*(?=\S)/];
/** "[ADG+16]" and "[Rao et al., 2021]". */
const NAMED = /^\s*\[(\p{L}[^\]\n]{0,60}\d{2,4}[a-z]?)\]\s*(?=\S)/u;
const MAX_LINES = 14;

/** The longest run of lines numbered 1, 2, 3, … A volume or page at the start of a line doesn't fit the count. */
function numberedRun(text: string[]): number[] {
  let best: number[] = [];
  for (const style of NUMBERS) {
    const numbers = text.map((line) => Number(style.exec(line.slice(0, 40))?.[1] ?? 0));
    // A list copied from the middle may begin at any number, but only on its first line.
    const firsts = numbers.flatMap((value, index) => value === 1 || (index === 0 && value > 0) ? [index] : []);
    for (const first of [...new Set([...firsts.slice(0, 4), ...firsts.slice(-12)])]) {
      const run = [first];
      for (let index = first + 1, last = numbers[first]!; index < text.length; index += 1) if (numbers[index]! > last && numbers[index]! <= last + 3) { run.push(index); last = numbers[index]!; }
      if (run.length > best.length) best = run;
    }
  }
  return best;
}

const cutAt = (text: string[], at: number[]) => at.map((from, i) => text.slice(from, Math.min(at[i + 1] ?? text.length, from + MAX_LINES)).join("\n"));

const isDated = (entry: string) => YEAR.test(entry) || /10\.\d{4}/.test(entry);
const dated = (entries: string[]) => entries.filter(isDated).length;

/** Splits a list the way that yields the most entries that look like references. */
function groups(lines: string[]): string[] {
  const text = lines.filter((line) => line.trim());
  const run = numberedRun(text);
  const named = text.flatMap((line, index) => NAMED.test(line.slice(0, 90)) ? [index] : []);
  const byAuthor = text.flatMap((line, index) => AUTHOR.test(line.slice(0, 160)) && (index === 0 || /[.\])\d/]\s*$|10\.\d{4,9}\/\S+$/.test(text[index - 1]!)) ? [index] : []);
  const blocks = lines.join("\n").split(/\n\s*\n/).filter((block) => block.trim());
  const ways = [
    run.length >= 2 || (run[0] === 0 && text.length < 8) ? cutAt(text, run) : [],
    named.length >= 2 ? cutAt(text, named) : [],
    blocks.length >= 2 && blocks.length < text.length && dated(blocks) >= blocks.length * 0.7 ? blocks : [],
    // Word gives one line per reference; a PDF wraps them, so most lines have no year of their own.
    dated(text) >= text.length * 0.75 ? text : [],
    // Without numbers, an entry that has no year is more likely an appendix than a reference.
    byAuthor.length >= 2 ? cutAt(text, byAuthor).filter(isDated) : []
  ];
  const most = Math.max(...ways.map(dated));
  return ways.find((way) => way.length && dated(way) >= most * 0.6) ?? [];
}

/** Volumes and pages look like years too. One in brackets is meant as a year; otherwise the last usually is. */
const yearsIn = (text: string): number[] => [...text.matchAll(/(?<![\d.\/-])(?:1[6-9]|20)\d{2}(?=[a-z]?\b)(?!\.\d)/g)].map(([year]) => Number(year)).filter((year) => year <= new Date().getFullYear() + 1);
const yearOf = (text: string): number | null => Number(/\(((?:1[6-9]|20)\d{2})[a-z]?\b/.exec(text)?.[1]) || yearsIn(text).at(-1) || null;

function toCitation(raw: string): Citation | null {
  const match = [...NUMBERS, NAMED].map((style) => style.exec(raw.slice(0, 90))).find(Boolean);
  const body = match ? raw.slice(match[0].length) : raw;
  const text = oneLine(body).slice(0, 700);
  const [dois = []] = doisIn(body);
  if (!dois.length && (text.length < 30 || !/\p{L}{3}/u.test(text))) return null;
  return { label: match?.[1] ?? null, text, title: null, authors: null, year: yearOf(text), dois };
}

/** The first DOI on the opening page that isn't one of the references is the manuscript's own. */
function ownDoi(content: string, cited: Set<string>): string | null {
  const opening = content.slice(0, 5_000);
  const stamp = /arXiv:(\d{4}\.\d{4,5})(?:v\d+)?\s+\[[\w.-]+\]/.exec(content);
  const own = stamp ? `10.48550/arxiv.${stamp[1]}` : doisIn(opening)[0]?.[0];
  return own && !cited.has(own) ? own : null;
}

/** `list` is for text that is nothing but references, such as something pasted. */
function readPrinted(content: string, list: boolean): Reading {
  const lines = content.split("\n");
  const regions: string[][] = []; let open: string[] | null = null;
  for (const line of lines) {
    // Headings are short; anything longer isn't worth a look.
    if (line.length > 160) { open?.push(line); continue; }
    if (HEADING.test(line)) { open = []; regions.push(open); } else if (open && AFTER.test(line)) open = null; else open?.push(line);
  }
  const written = lines.filter((line) => line.trim());
  // “References” in a table of contents opens a region too, but what follows it isn't a list of references.
  let entries = regions.map((region) => groups(region)).filter((found) => found.length && dated(found) >= found.length * 0.5).flat();
  if (!entries.length && (list || dated(written) >= written.length * 0.5)) entries = groups(lines);
  if (!entries.length) {
    // Physics journals print no heading, only the numbers.
    const run = numberedRun(written);
    const numbered = cutAt(written, run);
    if (run.length >= 5 && dated(numbered) >= run.length * 0.7) entries = numbered;
  }
  const citations = entries.flatMap((entry) => toCitation(entry) ?? []);
  const recognised = list || citations.length > 0;
  const seen = new Set(citations.flatMap((item) => item.dois));
  const own = list ? null : ownDoi(content, seen);
  // Anything else that carries a DOI: footnotes, or a list that couldn't be split.
  for (const dois of doisIn(content)) {
    // Journals also give each figure and table a DOI, built from the paper's own.
    if (dois.some((doi) => seen.has(doi)) || (own && dois.some((doi) => doi === own || (doi.startsWith(own) && /^[./]/.test(doi.slice(own.length)))))) continue;
    dois.forEach((doi) => seen.add(doi));
    citations.push({ label: null, text: "", title: null, authors: null, year: null, dois });
  }
  return { citations, own, recognised };
}

const fromReference = (item: Reference): Citation => ({
  label: null, title: item.title || null, authors: item.authors.join(", ") || null, year: item.year, dois: item.doi ? [item.doi] : [],
  text: [item.authors.slice(0, 6).join(", "), item.year && `(${item.year})`, item.title, item.venue].filter(Boolean).join(". ").slice(0, 700)
});

/** The entries of a .bbl file or a thebibliography environment. */
function readBibitems(content: string): Citation[] {
  return content.split(/\\bibitem\s*(?:\[[^\]]{0,300}\]\s*)?\{[^}]{0,300}\}/).slice(1).flatMap((entry) => toCitation(
    entry.replace(/\\end\{thebibliography\}[\s\S]*/, "").replace(/\\(?:doi|url|href|path)\b/g, " ").replace(/\\newblock/g, " ").replace(/\\[A-Za-z]+\*?/g, " ").replace(/\\(.)/g, "$1").replace(/[{}~]/g, " ")) ?? []);
}

/** Reads references out of whatever someone has: BibTeX, RIS, LaTeX, a pasted list, DOIs, or a whole manuscript. */
export function readCitations(input: string, { manuscript = false }: { manuscript?: boolean } = {}): Reading {
  const content = cleanText(input).replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "").replace(/\u00a0/g, " ");
  const all = (citations: Citation[]): Reading => ({ citations, own: null, recognised: true });
  let reading: Reading;
  if (!manuscript && /^TY  -/m.test(content)) reading = all(parseRis(content).map(fromReference));
  else if (!manuscript && /^\s*@\w+\s*[{(]/m.test(content)) reading = all(parseBibtex(content).map(fromReference));
  else if (!manuscript && /\\bibitem\b/.test(content)) reading = all(readBibitems(content));
  else {
    const bare = manuscript ? [] : content.split(/[\s,;]+/).filter(Boolean).map(normaliseDoi);
    reading = bare.length && bare.every(Boolean) ? all(bare.map((doi) => ({ label: null, text: "", title: null, authors: null, year: null, dois: [doi!] }))) : readPrinted(content, !manuscript);
  }
  const seen = new Set<string>();
  return { ...reading, citations: reading.citations.filter((item) => {
    if (!item.dois.length && !item.text) return false;
    const key = item.dois.length ? item.dois.at(-1)! : squash(item.title ?? item.text);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  }) };
}

// Recognising a paper by its title ----------------------------------------------

/** "R. P. Kerr, Phys. Rev. Lett. 11, 237 (1963)": a volume and a page, but no words that could be a title. */
export function isUntitled(item: Citation): boolean {
  if (item.title || !/\d+\s*[,:(]\s*[A-Z]?\d+/.test(item.text)) return false;
  const words = item.text.replace(/https?:\S+/g, " ").match(/(?<![\p{L}.])\p{Ll}{3,}/gu) ?? [];
  return words.filter((word) => !["and", "the", "for", "von", "van", "der", "den", "del", "see", "doi", "vol"].includes(word)).length < 3;
}

/** What to search for. Links and numbering only confuse a title search. */
export const searchText = (item: Citation): string => (item.title ? `${item.title} ${item.text.split(/[.,(]/)[0]}` : item.text).replace(/https?:\S+|\bdoi:?\s*\S+/gi, " ").replace(/\s+/g, " ").trim().slice(0, 350);

export const matchKey = (item: Citation): string => sha256(`${squash(item.title ?? searchText(item))}|${item.year ?? ""}${item.coauthor ? `|${squash(item.coauthor)}` : ""}`);

/** Where in a journal a paper stands. Many physics and chemistry lists print only this, not the title. */
export interface Place { volume: string | null; page: string | null }

/**
 * Strict on purpose: naming the wrong paper would be worse than naming none.
 * The whole title must be printed, or else its volume and first page, and the
 * year and the first author must fit as well.
 */
export function isSamePaper(item: Citation, work: Pick<Reference, "title" | "authors" | "year">, place: Place = { volume: null, page: null }): boolean {
  // "Titel [Title]": some lists add a translation that nobody prints.
  const plain = work.title.replace(/\s*\[[^\]]*\]\s*$/, "");
  const title = titleKey(plain.length >= 16 ? plain : work.title); const written = titleKey(item.text);
  const years = item.title ? [item.year].filter((year) => year !== null) : yearsIn(item.text);
  const titled = title.length >= 16 && (item.title ? titleKey(item.title) === title : written.includes(title));
  if (!titled) {
    if (item.title || !place.volume || !place.page || !work.year || !work.authors.length || !years.includes(work.year)) return false;
    const printed = item.text.split(/[^\p{L}\p{N}]+/u);
    const at = printed.indexOf(place.volume);
    // Volume first, then the page, as every style prints them.
    if (at < 0 || place.volume === place.page || printed.indexOf(place.page, at + 1) < 0) return false;
  }
  if (work.year && years.length && !years.some((year) => Math.abs(year - work.year!) <= 1)) return false;
  if (item.coauthor !== undefined) {
    // Initials say too little. Without a name to compare, the paper stays unidentified.
    const names = item.coauthor.split(/[\s.,]+/).map(squash).filter((part) => part.length >= 3);
    return work.authors.some((author) => { const parts = author.split(/[\s.,]+/).map(squash); return names.some((part) => parts.includes(part)); });
  }
  // A bare title with nothing beside it has to be long enough to be one of a kind.
  if (item.title && !item.authors) return item.year !== null || title.length >= 40;
  if (!work.authors.length) return true;
  const printed = item.authors ?? item.text;
  if (squash(printed).includes(squash(work.authors[0]!.trim().split(/\s+/).at(-1)!))) return true;
  // First and last names get swapped, and some people have only initials on record. A long title leaves little doubt.
  if (title.length < 40) return false;
  const words = new Set(printed.split(/[^\p{L}\p{M}'’-]+/u).map(squash));
  return title.length >= 70 || work.authors.some((author) => author.split(/[\s.,]+/).map(squash).some((part) => part.length >= 4 && words.has(part)));
}
