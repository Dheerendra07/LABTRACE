import { env } from "../config/env";
import { AppError } from "../lib/http";
import { normaliseDoi, plainText } from "../research/references";

/** ORCID's open registry. Only what the researcher made public there can be read. */
const ORCID = "https://pub.orcid.org/v3.0/";
const MAX_WORKS = 2_000;

export interface OrcidWork { title: string; doi: string | null; year: number | null; venue: string | null }
export interface OrcidRecord { orcid: string; name: string | null; works: OrcidWork[] }

/** Accepts an iD or its link. The last character is a checksum, so most typing mistakes are caught here. */
export function normaliseOrcid(value: string): string | null {
  const digits = /^(?:https?:\/\/)?(?:orcid\.org\/)?(\d{4})-?(\d{4})-?(\d{4})-?(\d{3}[\dXx])\/?$/.exec(value.trim());
  if (!digits) return null;
  const id = digits.slice(1).join("").toUpperCase();
  const total = [...id.slice(0, 15)].reduce((sum, digit) => (sum + Number(digit)) * 2, 0);
  const check = (12 - total % 11) % 11;
  return id[15] === (check === 10 ? "X" : String(check)) ? id.match(/.{4}/g)!.join("-") : null;
}

async function read(path: string): Promise<Record<string, any> | null> {
  let response: Response;
  const down = () => new AppError(503, "ORCID_UNAVAILABLE", "ORCID isn’t answering right now. Try again in a minute, or paste your DOIs instead.");
  try { response = await fetch(ORCID + path, { headers: { Accept: "application/json", "User-Agent": "LABTRACE/1.3 (research memory)" }, signal: AbortSignal.timeout(20_000), redirect: "follow" }); } catch { throw down(); }
  if (response.status === 404 || response.status === 409) { await response.body?.cancel(); return null; }
  if (!response.ok || Number(response.headers.get("content-length") ?? 0) > 20 * 1024 * 1024) { await response.body?.cancel(); throw down(); }
  try { return await response.json() as Record<string, any>; } catch { throw down(); }
}

export async function readOrcid(input: string): Promise<OrcidRecord> {
  if (!env.LABTRACE_PAPER_CHECKS) throw new AppError(503, "REGISTRY_OFF", "Looking papers up is turned off on this server.");
  const orcid = normaliseOrcid(input);
  if (!orcid) throw new AppError(400, "INVALID_ORCID", "That isn’t a valid ORCID iD. It looks like 0000-0002-1825-0097.");
  const [person, list] = await Promise.all([read(`${orcid}/personal-details`), read(`${orcid}/works`)]);
  if (!list) throw new AppError(404, "ORCID_NOT_FOUND", "ORCID has no public record with that iD.");
  const name = person?.name;
  const works = (Array.isArray(list.group) ? list.group : []).slice(0, MAX_WORKS).flatMap((entry: Record<string, any>): OrcidWork[] => {
    // The same work can come from several places. The researcher's preferred copy is first.
    const copies: Array<Record<string, any>> = entry["work-summary"] ?? [];
    const best = copies[0];
    const title = plainText(String(best?.title?.title?.value ?? "")).slice(0, 240);
    const ids = [entry, ...copies].flatMap((item) => (item?.["external-ids"]?.["external-id"] ?? []) as Array<Record<string, any>>);
    const own = ids.find((id) => id["external-id-type"] === "doi" && id["external-id-relationship"] === "self") ?? ids.find((id) => id["external-id-type"] === "arxiv" && id["external-id-relationship"] === "self");
    const doi = own ? normaliseDoi(String(own["external-id-normalized"]?.value ?? own["external-id-value"] ?? "")) : null;
    if (!title && !doi) return [];
    const year = Number(best?.["publication-date"]?.year?.value);
    return [{ title: title || doi!, doi, year: year >= 1000 && year <= 2200 ? year : null, venue: plainText(String(best?.["journal-title"]?.value ?? "")).slice(0, 240) || null }];
  });
  return { orcid, name: name ? plainText(String(name["credit-name"]?.value ?? [name["given-names"]?.value, name["family-name"]?.value].filter(Boolean).join(" "))).slice(0, 120) || null : null, works };
}
