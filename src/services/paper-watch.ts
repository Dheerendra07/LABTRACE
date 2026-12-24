import { env } from "../config/env";
import { applyRegistry, claimDuePapers, releasePapers } from "../db/paper-repository";
import { withTransaction } from "../db/pool";
import { findDois, titleAppearsIn } from "../research/references";
import type { PreparedSource } from "./pdf-ingestion";
import { findWork, type RegistryWork } from "./registry";

const BATCH = 40;
const PARALLEL = 3;
const EVERY_MS = 30 * 60_000;

/** Checks papers that are due. Each DOI is looked up once, however many libraries hold it. */
export async function checkDuePapers(workspaceId?: string): Promise<number> {
  if (!env.LABTRACE_PAPER_CHECKS) return 0;
  const due = await claimDuePapers(BATCH, workspaceId);
  const byDoi = new Map<string, typeof due>();
  for (const paper of due) byDoi.set(paper.doi, [...(byDoi.get(paper.doi) ?? []), paper]);
  const queue = [...byDoi];
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [doi, papers] = next;
      try {
        const work = await findWork(doi);
        // Unknown to the registry is an answer too: nothing to report, ask again next week.
        if (work) for (const paper of papers) await withTransaction((client) => applyRegistry(client, paper.workspaceId, paper.id, work));
      } catch {
        await releasePapers(papers.map((paper) => paper.id)).catch(() => undefined);
      }
    }
  }));
  return due.length;
}

const report = (error: unknown) => console.error(JSON.stringify({ level: "warn", event: "papers.check_failed", errorName: error instanceof Error ? error.name : "UnknownError" }));

/** Fire and forget, after an import. */
export const checkSoon = (workspaceId: string): void => { void checkDuePapers(workspaceId).catch(report); };

/** Runs shortly after every start as well, so a server that sleeps still catches up. */
export function watchPapers(): void {
  if (!env.LABTRACE_PAPER_CHECKS) return;
  const run = () => { void checkDuePapers().catch(report); };
  setTimeout(run, 15_000).unref();
  setInterval(run, EVERY_MS).unref();
}

/** Which paper is this PDF? Trusts a printed DOI only if that paper's title is printed too. */
export async function identifyPdf(source: PreparedSource): Promise<RegistryWork | null> {
  if (!env.LABTRACE_PAPER_CHECKS) return null;
  const opening = source.passages.filter((passage) => (passage.page ?? 1) <= 2).map((passage) => passage.text).join("\n");
  const attempt = async () => {
    for (const doi of findDois(opening).slice(0, 2)) {
      const work = await findWork(doi).catch(() => null);
      if (work && titleAppearsIn(work.title, opening)) return work;
    }
    return null;
  };
  // An upload never waits long for, or fails because of, somebody else's server.
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 7_000); });
  return Promise.race([attempt(), limit]).finally(() => clearTimeout(timer));
}
