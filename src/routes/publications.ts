import { Router, type Response } from "express";
import { z } from "zod";
import {
  addPublications, forgetPublications, listPublications, markNoticesSeen, removePublication, updatePublication
} from "../db/publication-repository";
import { AppError, parse, route, uuidParam } from "../lib/http";
import { cleanText } from "../lib/text";
import { personOf, requireSession } from "../middleware/auth";
import { checkRateLimiter } from "../middleware/rate-limit";
import { draftDeclaration } from "../research/declaration";
import { parseReferences } from "../research/references";
import { readOrcid } from "../services/orcid";
import { checkPublicationsSoon, isChecking } from "../services/publications";

/** A person's own papers. Everything here belongs to whoever is signed in and is never shown to their workspace. */
export const publicationsRouter = Router();
publicationsRouter.use(requireSession);

const MAX_ADDED = 500;

async function sendList(res: Response, status = 200, extra: Record<string, unknown> = {}): Promise<void> {
  const { userId } = personOf(res);
  res.status(status).json({ ...await listPublications(userId), checking: isChecking(userId), ...extra });
}

publicationsRouter.get("/", route(async (_req, res) => {
  const { userId } = personOf(res);
  const list = await listPublications(userId);
  // Something was never answered, perhaps because the server restarted.
  if (list.publications.some((paper) => paper.state === "pending")) checkPublicationsSoon(userId);
  res.json({ ...list, checking: isChecking(userId) });
}));

publicationsRouter.post("/orcid", checkRateLimiter, route(async (req, res) => {
  const { orcid } = parse(z.object({ orcid: z.string().trim().min(16, "An ORCID iD has 16 digits.").max(60) }).strict(), req.body);
  const { userId } = personOf(res);
  const record = await readOrcid(orcid);
  const { added } = await addPublications(userId, record.works, "orcid", record.orcid);
  checkPublicationsSoon(userId);
  await sendList(res, 201, { added, found: record.works.length, name: record.name });
}));

publicationsRouter.post("/", checkRateLimiter, route(async (req, res) => {
  const { references } = parse(z.object({ references: z.string().min(5, "Choose a file or paste your DOIs.").max(1_900_000) }).strict(), req.body);
  const { userId } = personOf(res);
  const found = parseReferences(references);
  if (!found.length) throw new AppError(422, "NO_REFERENCES", "No papers were found. Paste DOIs, or choose a .bib or .ris file.");
  if (found.length > MAX_ADDED) throw new AppError(413, "TOO_MANY_REFERENCES", `That’s ${found.length} papers. Add up to ${MAX_ADDED} at a time.`);
  const { added } = await addPublications(userId, found.map((item) => ({ ...item, title: item.title || item.doi! })), "added");
  checkPublicationsSoon(userId);
  await sendList(res, 201, { added, found: found.length });
}));

publicationsRouter.post("/seen", route(async (_req, res) => { await markNoticesSeen(personOf(res).userId); res.json({ status: "seen" }); }));

publicationsRouter.get("/declaration", route(async (req, res) => {
  // "Today" depends on where someone is, so their device says which day it is; a day either way is all that can differ.
  const { today } = parse(z.object({ today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((day) => Math.abs(Date.parse(day) - Date.now()) < 2 * 86_400_000, "That isn’t today’s date.").default(() => new Date().toISOString().slice(0, 10)) }), req.query);
  const person = personOf(res);
  const { publications } = await listPublications(person.userId);
  if (!publications.length) throw new AppError(409, "NO_PUBLICATIONS", "Add your papers first.");
  const pending = publications.filter((paper) => paper.state === "pending").length;
  const unknown = publications.filter((paper) => paper.state === "unknown" || paper.state === "unmatched");
  const draft = draftDeclaration({
    name: person.displayName, today, papers: publications.filter((paper) => paper.state === "retracted"),
    known: publications.length - pending - unknown.length, unknown: unknown.length
  });
  res.json({ ...draft, pending, unchecked: unknown.map(({ id, title, year }) => ({ id, title, year })), concerns: publications.filter((paper) => paper.state === "concern").length });
}));

publicationsRouter.patch("/:id", route(async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().max(2_000).nullable() }).strict(), req.body);
  await updatePublication(personOf(res).userId, uuidParam(req, "id", "That paper"), { reason: reason ? cleanText(reason).trim() || null : null });
  res.json({ status: "saved" });
}));

publicationsRouter.delete("/:id", route(async (req, res) => { await removePublication(personOf(res).userId, uuidParam(req, "id", "That paper")); res.json({ status: "removed" }); }));
publicationsRouter.delete("/", route(async (_req, res) => { await forgetPublications(personOf(res).userId); res.json({ status: "forgotten" }); }));
