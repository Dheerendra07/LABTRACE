import { createExampleWorkspace, deleteWorkspaceById, findExampleWorkspace, openWorkspace } from "../db/auth-repository";
import { createExperiment } from "../db/experiment-repository";
import { createFinding } from "../db/finding-repository";
import { saveSource } from "../db/library-repository";
import { applyRegistry } from "../db/paper-repository";
import { database, withTransaction, type Scope } from "../db/pool";
import { prepareText } from "./pdf-ingestion";

/**
 * A small, invented research project that shows what the app does: a paper that
 * gets retracted, a dead end worth remembering, a disagreement and a result
 * nobody has written down yet. Built with the same functions people use.
 */
async function fill(scope: Scope): Promise<void> {
  const db = database();
  const paper = async (title: string, authors: string[], year: number, text: string) => {
    const saved = await saveSource(scope, prepareText(title, text), { fileName: "example.txt", documentType: "paper", paper: { title, authors, year, venue: "Journal of Invented Results", doi: null, abstract: null } });
    const passage = await db.query<{ id: string }>("SELECT id FROM document_chunks WHERE document_version_id = $1 ORDER BY ordinal LIMIT 1", [saved.versionId]);
    return { documentId: saved.documentId, passage: passage.rows[0]!.id };
  };
  const age = (id: string, days: number) => db.query("UPDATE experiments SET created_at = now() - $2 * interval '1 day', updated_at = now() - $2 * interval '1 day' WHERE id = $1", [id, days]);

  const naps = await paper("Short naps and word recall in students", ["Mira Example", "Tom Sample"], 2021,
    "Students who napped for twenty minutes recalled more words than students who rested awake. The difference was largest when the nap came straight after learning.");
  const coffee = await paper("Coffee before learning doubles recall", ["Ivo Placeholder"], 2019,
    "Drinking coffee ten minutes before learning doubled the number of words recalled the next day.");

  const first = await createExperiment(scope, {
    title: "Twenty minute nap before a word test", hypothesis: "A short nap improves word recall", methodSummary: "24 students, nap or quiet rest, then a list of 40 words.",
    outcomeStatus: "succeeded", learnings: "Recall rose, but only when the room was dark and quiet.", metrics: { "Words recalled": "+4.1", n: 24 }, environment: { Location: "Room 12", Date: "March" }, tags: ["naps"], isSynthetic: true
  });
  const second = await createExperiment(scope, {
    title: "Twenty minute nap before a word test, noisy room", hypothesis: "A short nap improves word recall", methodSummary: "Same as the first attempt, in the open library.",
    outcomeStatus: "failed", learnings: "Half the group never fell asleep. Check that people actually sleep before testing recall.", metrics: { "Words recalled": "-0.3", n: 22 }, environment: { Location: "Library", Date: "April" }, tags: ["naps"], parentExperimentId: first.id, isSynthetic: true
  });
  const planned = await createExperiment(scope, {
    title: "Nap length: ten against thirty minutes", hypothesis: "Ten minutes is enough", methodSummary: "Two groups, dark room, same word list.", outcomeStatus: "not_run", tags: ["naps"], isSynthetic: true
  });
  await Promise.all([age(first.id, 60), age(second.id, 35), age(planned.id, 16)]);

  await createFinding(scope, {
    statement: "A short nap helps people remember words, if they really fall asleep.", status: "supported", sourceKind: "researcher_note",
    evidence: [{ sourceId: naps.passage, role: "supports" }, { sourceId: first.id, role: "supports" }, { sourceId: second.id, role: "context" }]
  });
  await createFinding(scope, {
    statement: "Coffee before learning improves recall the next day.", status: "supported", sourceKind: "paper", evidence: [{ sourceId: coffee.passage, role: "supports" }]
  });
  // Last, so the finding above is caught out by it.
  await withTransaction((client) => applyRegistry(client, scope.workspaceId, coffee.documentId, {
    version: null, notices: [{ key: "example", severity: "retracted", label: "Retraction (invented for this example)", doi: null, publishedOn: "2024-02-01" }]
  }));
}

/** Opens the person's example workspace, making it the first time. */
export async function openExample(sessionId: string, userId: string): Promise<string> {
  let id = await findExampleWorkspace(userId);
  if (!id) {
    const created = await createExampleWorkspace(userId);
    id = created.id;
    if (created.fresh) {
      try { await fill({ workspaceId: id, userId }); }
      catch (error) { await deleteWorkspaceById(id); throw error; }
    }
  }
  await openWorkspace(sessionId, id);
  return id;
}
