import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import { z } from "zod";
import { env } from "../config/env";
import { listStatus } from "../db/retraction-repository";
import { AppError, parse } from "../lib/http";
import { receiveFile } from "../lib/upload";
import { isSameOrigin, requireSession } from "../middleware/auth";
import { checkRateLimiter, openCheckRateLimiter } from "../middleware/rate-limit";
import { MAX_CITATIONS, readCitations } from "../research/citations";
import { readManuscript } from "../services/manuscript";
import { checkCitations, type CheckedCitation, type Verdict } from "../services/reference-check";

/**
 * Checks a reference list for retractions. The open version needs no account;
 * neither keeps the list, the file, or a record that somebody asked.
 */
export const checkRouter = Router();

const MAX_FILE_MB = 25;
const KEEP_ALIVE_MS = 15_000;

/** How much one kind of visitor may do. People with an account have their own room, so a busy day on the open page never locks them out. */
interface Allowance { searches: number; files: number; checks: number; reading: number; running: number }
const OPEN: Allowance = { searches: 40, files: 4, checks: 20, reading: 0, running: 0 };
const MEMBER: Allowance = { searches: 150, files: 3, checks: 20, reading: 0, running: 0 };

const busy = () => new AppError(503, "BUSY", "Many lists are being checked right now. Try again in a minute.");

/** Files are held in memory until they are read, so only a few may arrive at once. */
function admit(allowance: Allowance) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!env.LABTRACE_PAPER_CHECKS) return next(new AppError(503, "REGISTRY_OFF", "Checking references is turned off on this server."));
    if (allowance.running >= allowance.checks || (req.is("multipart/form-data") && allowance.reading >= allowance.files)) return next(busy());
    allowance.running += 1;
    res.once("close", () => { allowance.running -= 1; });
    if (req.is("multipart/form-data")) {
      allowance.reading += 1;
      let held = true;
      const release = () => { if (held) { held = false; allowance.reading -= 1; } };
      res.locals.release = release;
      res.once("close", release);
    }
    next();
  };
}

const file = receiveFile(MAX_FILE_MB, "FILE_TOO_LARGE", "The file");

function check(allowance: Allowance) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const stopped = new AbortController();
    res.once("close", () => stopped.abort());
    run(req, res, allowance, stopped.signal).catch((error: unknown) => { if (!stopped.signal.aborted) next(error); });
  };
}

async function run(req: Request, res: Response, allowance: Allowance, signal: AbortSignal): Promise<void> {
  let input: { text: string; manuscript: boolean };
  if (req.file) {
    if (!req.file.buffer.length) throw new AppError(422, "EMPTY_FILE", "That file is empty.");
    input = await readManuscript(req.file.buffer, signal);
    // The bytes are no longer needed; a long check shouldn't hold on to them.
    delete req.file; (res.locals.release as (() => void) | undefined)?.();
  } else {
    input = { text: parse(z.object({ references: z.string().max(1_900_000, "That list is too long. Upload it as a file.") }).strict(), req.body).references, manuscript: false };
  }
  const { citations: found, own, recognised } = readCitations(input.text, input);
  if (!found.length) {
    throw new AppError(422, "NO_REFERENCES", input.manuscript ? "No reference list was found in this file. Paste the references instead, one per line."
      : "No references were found. Paste DOIs or a reference list, or choose a .bib, .ris, Word or PDF file.");
  }
  const citations = found.slice(0, MAX_CITATIONS);

  res.status(200).set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
  res.flushHeaders();
  const send = (event: string, payload: unknown) => { if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`); };
  // Proxies close a connection that says nothing for a while.
  const alive = setInterval(() => { if (!res.destroyed) res.write(": working\n\n"); }, KEEP_ALIVE_MS);
  const counts: Partial<Record<Verdict, number>> = {};
  try {
    send("meta", { total: citations.length, found: found.length, own, recognised, list: await listStatus() });
    for await (const event of checkCitations(citations, { searches: allowance.searches, signal })) {
      if (event.type === "progress") send("progress", { done: event.done, total: event.total });
      else { event.items.forEach((item: CheckedCitation) => { counts[item.verdict] = (counts[item.verdict] ?? 0) + 1; }); send("items", event.items); }
    }
    send("complete", { counts, checkedAt: new Date().toISOString() });
  } catch (error) {
    // The connection is already open, so a failure has to travel inside it.
    if (!signal.aborted) {
      console.error(JSON.stringify({ level: "error", event: "check.failed", requestId: res.locals.requestId, errorName: error instanceof Error ? error.name : "UnknownError" }));
      send("error", { message: "The check stopped before it was finished. What you see so far is correct, but the rest wasn’t looked at." });
    }
  } finally { clearInterval(alive); res.end(); }
}

const sameOrigin = (req: Request, _res: Response, next: NextFunction): void => next(isSameOrigin(req) ? undefined : new AppError(403, "CROSS_ORIGIN_REQUEST", "Cross-origin requests are not allowed."));

checkRouter.post("/", sameOrigin, openCheckRateLimiter, admit(OPEN), file, check(OPEN));
checkRouter.post("/member", requireSession, checkRateLimiter, admit(MEMBER), file, check(MEMBER));
