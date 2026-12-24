import { env } from "../config/env";
import { AppError } from "../lib/http";
import type { Place } from "../research/citations";
import { normaliseDoi, plainText, type Reference } from "../research/references";

/**
 * Public scholarly registries: Crossref (journals, and the Retraction Watch
 * database) and DataCite (arXiv, datasets). Only a DOI is ever sent, never
 * anything a person wrote.
 */
const CROSSREF = "https://api.crossref.org/works/";
const DATACITE = "https://api.datacite.org/dois/";
const TIMEOUT_MS = 8_000;
/** Lists of papers take a registry much longer than one paper does. */
const LIST_TIMEOUT_MS = 30_000;
/** Small enough to answer in a few seconds, and for the address to stay short. */
const PER_REQUEST = 40;
const FIELDS = "DOI,title,author,issued,container-title,publisher,updated-by,abstract";
const MAX_BYTES = 6 * 1024 * 1024;

export type Severity = "retracted" | "concern" | "corrected" | "info";
export interface Notice { key: string; severity: Severity; label: string; doi: string | null; publishedOn: string | null }
export interface RegistryWork extends Reference { doi: string; notices: Notice[]; version: number | null }

const unavailable = () => new AppError(503, "REGISTRY_UNAVAILABLE", "The paper registry isn’t answering right now. Try again in a minute, or add the PDF instead.");

/** Crossref answers more generously when it knows whom to write to. The operator decides whether to say. */
const AGENT = `LABTRACE/1.3 (research memory${env.LABTRACE_CONTACT_EMAIL ? `; mailto:${env.LABTRACE_CONTACT_EMAIL}` : ""})`;

async function fetchJson(url: string, timeoutMs = TIMEOUT_MS, signal?: AbortSignal): Promise<Record<string, any> | null> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { Accept: "application/json", "User-Agent": AGENT }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs), redirect: "follow" });
  } catch { throw unavailable(); }
  if (response.status === 404) { await response.body?.cancel(); return null; }
  if (!response.ok || Number(response.headers.get("content-length") ?? 0) > MAX_BYTES) { await response.body?.cancel(); throw unavailable(); }
  try { return await response.json() as Record<string, any>; } catch { throw unavailable(); }
}

export function severityOf(type: string): Severity {
  const name = type.toLowerCase().replace(/[^a-z]+/g, "_");
  if (/partial_retraction|expression_of_concern|^concern/.test(name)) return "concern";
  if (/reinstat/.test(name)) return "info";
  if (/retract|withdraw|removal/.test(name)) return "retracted";
  return /correct|corrigend|errat/.test(name) ? "corrected" : "info";
}

/** The worst notice still standing. A later reinstatement clears a retraction. */
export function standingFlag(notices: Array<Pick<Notice, "severity" | "label" | "publishedOn">>): Exclude<Severity, "info"> | null {
  const reinstated = notices.filter((item) => /reinstat/i.test(item.label)).map((item) => item.publishedOn ?? "").sort().at(-1);
  const standing = notices.filter((item) => !(reinstated !== undefined && item.severity !== "corrected" && (item.publishedOn ?? "") <= reinstated));
  return (["retracted", "concern", "corrected"] as const).find((severity) => standing.some((item) => item.severity === severity)) ?? null;
}

const pad = (value: number) => String(value).padStart(2, "0");
function dateFrom(parts: unknown): string | null {
  const [year, month = 1, day = 1] = Array.isArray(parts) ? parts as number[] : [];
  return Number.isInteger(year) && year! > 1000 && year! < 2200 ? `${year}-${pad(month || 1)}-${pad(day || 1)}` : null;
}

function fromCrossref(doi: string, work: Record<string, any>): RegistryWork {
  const updates: Array<Record<string, any>> = Array.isArray(work["updated-by"]) ? work["updated-by"] : [];
  const curated = updates.filter((item) => item.source === "retraction-watch");
  const graver = (item: Record<string, any>) => ["retracted", "concern"].includes(severityOf(String(item.type ?? "")));
  // Publishers sometimes link the wrong notice, with the wrong date. Where Retraction Watch has checked one by hand, theirs counts.
  const trusted = [...curated, ...updates.filter((item) => item.source !== "retraction-watch" && !(graver(item) && curated.some((other) => severityOf(String(other.type ?? "")) === severityOf(String(item.type ?? "")))))];
  const seen = new Set<string>();
  const notices = trusted.filter((item) => { const id = `${severityOf(String(item.type ?? ""))}:${String(item.DOI ?? Math.random()).toLowerCase()}`; return !seen.has(id) && Boolean(seen.add(id)); }).map((item): Notice => {
    const label = String(item.label || item.type || "Update").slice(0, 80);
    const noticeDoi = item.DOI ? String(item.DOI).toLowerCase().slice(0, 200) : null;
    return { key: `${String(item.type).slice(0, 60)}:${noticeDoi ?? ""}`, severity: severityOf(String(item.type ?? "")), label, doi: noticeDoi, publishedOn: dateFrom(item.updated?.["date-parts"]?.[0]) };
  });
  // Some publishers only change the title and never register a notice.
  const marked = /^\s*(?:(?:RETRACTED|WITHDRAWN)\b[^a-z:]*:|\[Retracted\])/.test(plainText(String(work.title?.[0] ?? "")));
  if (marked && !notices.some((item) => item.severity === "retracted")) notices.push({ key: "title:retracted", severity: "retracted", label: "Marked as retracted by the publisher", doi: null, publishedOn: null });
  return {
    doi, notices, version: null,
    // Publishers prefix the title itself once a paper is retracted; the flag already says so.
    // “Retracted: …” in small letters is how some of them title the notice, which is a different paper.
    title: plainText(String(work.title?.[0] ?? "")).replace(/^(?:(?:RETRACTED(?: ARTICLE| PAPER| CHAPTER)?|WITHDRAWN|REMOVED)\s*:|\[Retracted\])\s*/, "").slice(0, 240),
    authors: (work.author ?? []).map((person: Record<string, string>) => plainText(person.name ?? [person.given, person.family].filter(Boolean).join(" "))).filter(Boolean).slice(0, 100),
    year: work.issued?.["date-parts"]?.[0]?.[0] ?? null, venue: plainText(String(work["container-title"]?.[0] ?? work.publisher ?? "")).slice(0, 240) || null,
    abstract: plainText(String(work.abstract ?? "")).replace(/^(?:abstract|summary)[:.\s]+/i, "").slice(0, 12_000) || null
  };
}

function fromDatacite(doi: string, data: Record<string, any>): RegistryWork {
  const abstract = (data.descriptions ?? []).find((item: Record<string, string>) => item.descriptionType === "Abstract")?.description;
  return {
    doi, notices: [], version: /^\d{1,4}$/.test(String(data.version ?? "")) ? Number(data.version) : null,
    title: plainText(String(data.titles?.[0]?.title ?? "")).slice(0, 240),
    authors: (data.creators ?? []).map((person: Record<string, string>) => plainText(person.givenName ? `${person.givenName} ${person.familyName ?? ""}` : String(person.name ?? ""))).filter(Boolean).slice(0, 100),
    year: Number(data.publicationYear) || null, venue: plainText(String(typeof data.publisher === "string" ? data.publisher : data.publisher?.name ?? "")).slice(0, 240) || null,
    abstract: abstract ? plainText(String(abstract)).slice(0, 12_000) || null : null
  };
}

function assertLookups(): void {
  if (!env.LABTRACE_PAPER_CHECKS) throw new AppError(503, "REGISTRY_OFF", "Looking papers up is turned off on this server.");
}

/** Looks a paper up. Returns null when neither registry knows it. */
export async function findWork(input: string): Promise<RegistryWork | null> {
  if (!env.LABTRACE_PAPER_CHECKS) throw new AppError(503, "REGISTRY_OFF", "Looking papers up is turned off on this server. Add the PDF instead.");
  const doi = normaliseDoi(input);
  if (!doi) throw new AppError(400, "INVALID_DOI", "That doesn’t look like a DOI or arXiv link. A DOI starts with 10.");
  const path = encodeURIComponent(doi);
  // arXiv registers with DataCite, almost everything else with Crossref.
  const preprint = doi.startsWith("10.48550/");
  const crossref = preprint ? null : (await fetchJson(CROSSREF + path))?.message;
  if (crossref) return fromCrossref(doi, crossref);
  const datacite = (await fetchJson(DATACITE + path))?.data?.attributes;
  return datacite ? fromDatacite(doi, datacite) : null;
}

// Many papers at once ---------------------------------------------------------

/**
 * Crossref asks anonymous clients for one list request at a time and one a
 * second. Everyone shares that turn: people waiting go before weekly checks.
 */
const PAUSE_MS = env.NODE_ENV === "test" ? 0 : env.LABTRACE_CONTACT_EMAIL ? 350 : 1_050;
const MAX_WAITING = 300;
const lanes: { people: Array<() => void>; background: Array<() => void> } = { people: [], background: [] };
let taken = false;

const passTurn = () => { const next = lanes.people.shift() ?? lanes.background.shift(); if (next) next(); else taken = false; };
export type Lane = keyof typeof lanes;

async function inTurn<T>(lane: Lane, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  if (taken) {
    if (lanes[lane].length >= MAX_WAITING) throw new AppError(503, "BUSY", "Many papers are being checked right now. Try again in a few minutes.");
    await new Promise<void>((resolve) => lanes[lane].push(resolve));
  }
  taken = true;
  try { signal?.throwIfAborted(); return await work(); }
  finally { if (signal?.aborted) passTurn(); else setTimeout(passTurn, PAUSE_MS); }
}

const chunks = <T>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/**
 * Looks many DOIs up. Yields answers as they arrive: a paper, or null when no
 * registry knows that DOI. A DOI that is never yielded could not be asked about.
 */
export async function* findWorks(dois: string[], { lane = "people", signal }: { lane?: Lane; signal?: AbortSignal } = {}): AsyncGenerator<Map<string, RegistryWork | null>> {
  assertLookups();
  const all = [...new Set(dois)];
  const preprints = all.filter((doi) => doi.startsWith("10.48550/"));
  const missing = new Set(preprints);
  for (const part of chunks(all.filter((doi) => !doi.startsWith("10.48550/")), PER_REQUEST)) {
    const found = new Map<string, RegistryWork | null>();
    // A comma separates filters, so a DOI that contains one has to be asked about alone.
    const plain = part.filter((doi) => !doi.includes(","));
    try {
      const body = plain.length ? await inTurn(lane, signal, () => fetchJson(`${CROSSREF.slice(0, -1)}?rows=${PER_REQUEST}&select=${FIELDS}&filter=${plain.map((doi) => `doi:${encodeURIComponent(doi)}`).join(",")}`, LIST_TIMEOUT_MS, signal)) : null;
      for (const item of body?.message?.items ?? []) { const doi = String(item.DOI ?? "").toLowerCase(); if (part.includes(doi)) found.set(doi, fromCrossref(doi, item)); }
      for (const doi of part) if (!found.has(doi)) missing.add(doi);
    } catch { signal?.throwIfAborted(); }
    if (found.size) yield found;
  }
  for (const part of chunks([...missing], PER_REQUEST)) {
    const found = new Map<string, RegistryWork | null>(); const rest: string[] = [];
    try {
      const query = part.map((doi) => `"${doi.replace(/["\\]/g, "")}"`).join(" OR ");
      const body = await fetchJson(`${DATACITE.slice(0, -1)}?page[size]=${PER_REQUEST}&query=${encodeURIComponent(`doi:(${query})`)}`, LIST_TIMEOUT_MS, signal);
      for (const item of body?.data ?? []) { const doi = String(item.id ?? "").toLowerCase(); if (part.includes(doi)) found.set(doi, fromDatacite(doi, item.attributes ?? {})); }
      for (const doi of part) if (!found.has(doi)) { if (doi.startsWith("10.48550/")) found.set(doi, null); else rest.push(doi); }
    } catch { signal?.throwIfAborted(); }
    // An older DOI can point at a newer one, which only a direct question reveals.
    for (const doi of rest) {
      try { const work = (await fetchJson(CROSSREF + encodeURIComponent(doi), TIMEOUT_MS, signal))?.message; found.set(doi, work ? fromCrossref(doi, work) : null); } catch { signal?.throwIfAborted(); }
    }
    if (found.size) yield found;
  }
}

/** Papers whose title resembles a printed reference. The caller decides whether one really is it. */
export async function searchWorks(reference: string, { lane = "people", signal }: { lane?: Lane; signal?: AbortSignal } = {}): Promise<Array<{ work: RegistryWork; place: Place }>> {
  assertLookups();
  const body = await inTurn(lane, signal, () => fetchJson(`${CROSSREF.slice(0, -1)}?rows=5&select=${FIELDS},volume,page,article-number&query.bibliographic=${encodeURIComponent(reference.slice(0, 350))}`, LIST_TIMEOUT_MS, signal));
  return (body?.message?.items ?? []).filter((item: Record<string, unknown>) => item.DOI).map((item: Record<string, any>) => ({
    work: fromCrossref(String(item.DOI).toLowerCase(), item),
    place: { volume: item.volume ? String(item.volume) : null, page: String(item.page ?? item["article-number"] ?? "").split(/[-–,]/)[0]!.trim() || null }
  }));
}
