import { env } from "../config/env";
import { AppError } from "../lib/http";
import { normaliseDoi, plainText, type Reference } from "../research/references";

/**
 * Public scholarly registries: Crossref (journals, and the Retraction Watch
 * database) and DataCite (arXiv, datasets). Only a DOI is ever sent, never
 * anything a person wrote.
 */
const CROSSREF = "https://api.crossref.org/works/";
const DATACITE = "https://api.datacite.org/dois/";
const TIMEOUT_MS = 8_000;
const MAX_BYTES = 6 * 1024 * 1024;

export type Severity = "retracted" | "concern" | "corrected" | "info";
export interface Notice { key: string; severity: Severity; label: string; doi: string | null; publishedOn: string | null }
export interface RegistryWork extends Reference { doi: string; notices: Notice[]; version: number | null }

const unavailable = () => new AppError(503, "REGISTRY_UNAVAILABLE", "The paper registry isn’t answering right now. Try again in a minute, or add the PDF instead.");

async function fetchJson(url: string): Promise<Record<string, any> | null> {
  let response: Response;
  try {
    response = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "LABTRACE/1.1 (research memory)" }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "follow" });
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
  const notices = (Array.isArray(work["updated-by"]) ? work["updated-by"] : []).map((item: Record<string, any>): Notice => {
    const label = String(item.label || item.type || "Update").slice(0, 80);
    const noticeDoi = item.DOI ? String(item.DOI).toLowerCase().slice(0, 200) : null;
    return { key: `${String(item.type).slice(0, 60)}:${noticeDoi ?? ""}`, severity: severityOf(String(item.type ?? "")), label, doi: noticeDoi, publishedOn: dateFrom(item.updated?.["date-parts"]?.[0]) };
  });
  return {
    doi, notices, version: null,
    // Publishers prefix the title itself once a paper is retracted; the flag already says so.
    title: plainText(String(work.title?.[0] ?? "")).replace(/^(?:RETRACTED(?: ARTICLE)?|WITHDRAWN|REMOVED)\s*:\s*/i, "").slice(0, 240),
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
