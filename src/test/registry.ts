import { afterAll, beforeAll, beforeEach, vi } from "vitest";
import { databaseConfigured, pool } from "../db/pool";

type Work = Record<string, any>;
/** Stands in for Crossref, DataCite and ORCID. Every other address is left alone. */
export const registry = {
  works: new Map<string, Work>(), preprints: new Map<string, Work>(), people: new Map<string, { name?: [string, string]; works: Work[] }>(),
  /** DOIs that were asked about, lists that were asked for, and titles that were searched. */
  asked: [] as string[], lists: [] as string[][], searched: [] as string[],
  /** The Retraction Watch file, as CSV, and its version. */
  list: "", listVersion: "\"1\"", listAsked: [] as Array<string | null>,
  down: false, searchDown: false, slowMs: 0, agent: ""
};
const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const missing = () => new Response("Resource not found.", { status: 404 });

async function answer(url: URL): Promise<Response> {
  if (registry.slowMs) await new Promise((resolve) => setTimeout(resolve, registry.slowMs));
  if (registry.down) return new Response("busy", { status: 503 });
  if (url.host === "pub.orcid.org") {
    const [, orcid, what] = /^\/v3\.0\/([^/]+)\/(.+)$/.exec(url.pathname) ?? [];
    const person = registry.people.get(orcid ?? "");
    if (!person) return missing();
    return Response.json(what === "works" ? { group: person.works } : { name: person.name ? { "given-names": { value: person.name[0] }, "family-name": { value: person.name[1] }, "credit-name": null } : null });
  }
  const crossref = url.host === "api.crossref.org"; const known = crossref ? registry.works : registry.preprints;
  const single = /^\/(?:works|dois)\/(.+)$/.exec(url.pathname)?.[1];
  if (single) {
    const doi = decodeURIComponent(single); registry.asked.push(doi);
    const found = known.get(doi);
    return found ? Response.json(crossref ? { message: found } : { data: { attributes: found } }) : missing();
  }
  const search = url.searchParams.get("query.bibliographic");
  if (search !== null) {
    registry.searched.push(search);
    if (registry.searchDown) return new Response("busy", { status: 503 });
    const items = [...known].filter(([, work]) => letters(search).includes(letters(work.title[0]).replace(/^retracted /, "").slice(0, 25))).map(([doi, work]) => ({ DOI: doi, ...work }));
    return Response.json({ message: { items } });
  }
  const dois = crossref ? url.searchParams.get("filter")!.split(",").map((item) => item.replace(/^doi:/, "")) : [...url.searchParams.get("query")!.matchAll(/"([^"]+)"/g)].map((match) => match[1]!);
  registry.lists.push(dois);
  const items = dois.flatMap((doi) => known.has(doi) ? [[doi, known.get(doi)!] as const] : []);
  return Response.json(crossref ? { message: { items: items.map(([doi, work]) => ({ DOI: doi.toUpperCase(), ...work })) } } : { data: items.map(([id, attributes]) => ({ id, attributes })) });
}

/** Call once at the top of a test file. */
export function useFakeRegistry(): void {
  const realFetch = globalThis.fetch;
  beforeAll(() => {
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (!["api.crossref.org", "api.datacite.org", "pub.orcid.org", "gitlab.com"].includes(url.host)) return realFetch(input, init);
      if (url.host === "gitlab.com") {
        const version = new Headers(init?.headers).get("if-none-match"); registry.listAsked.push(version);
        return registry.down ? new Response("busy", { status: 503 }) : version === registry.listVersion ? new Response(null, { status: 304 }) : new Response(registry.list, { headers: { etag: registry.listVersion } });
      }
      registry.agent = new Headers(init?.headers).get("user-agent") ?? "";
      init?.signal?.throwIfAborted();
      return answer(url);
    });
  });
  beforeEach(async () => {
    registry.works.clear(); registry.preprints.clear(); registry.people.clear();
    Object.assign(registry, { asked: [], lists: [], searched: [], list: "", listVersion: "\"1\"", listAsked: [], down: false, searchDown: false, slowMs: 0 });
    await forgetAnswers();
  });
  afterAll(() => { vi.unstubAllGlobals(); });
}

/** Clears what the registries said before, as if enough time had passed. */
export async function forgetAnswers(): Promise<void> {
  if (databaseConfigured) { await pool!.query("DELETE FROM data_syncs"); await pool!.query("DELETE FROM retraction_records"); await pool!.query("DELETE FROM registry_works"); await pool!.query("DELETE FROM registry_matches"); }
}

export const paper = (title: string, extra: Work = {}): Work => ({
  title: [title], author: [{ given: "Asha", family: "Rao" }, { given: "Ben", family: "Okafor" }], issued: { "date-parts": [[2021, 3]] }, "container-title": ["Journal of Small Results"], ...extra
});
export const noticed = (type: string, date: number[] | null = [2025, 6, 1], doi = `10.1000/${type}`): Work => ({ type, label: type[0]!.toUpperCase() + type.slice(1).replace(/_/g, " "), DOI: doi, ...(date ? { updated: { "date-parts": [date] } } : {}) });
