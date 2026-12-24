import type { EvidenceRecord, RankedEvidence, SourceType } from "../research/types";
import { sha256 } from "../lib/text";
import { database, type Db } from "./pool";

/**
 * One loader for every kind of research record. Search results, provider
 * results, saved receipts and provenance checks all resolve through it, so
 * text can only ever come from this workspace's own rows.
 */
export async function loadEvidence(workspaceId: string, ids: string[], db: Db = database()): Promise<Map<string, EvidenceRecord>> {
  const records = new Map<string, EvidenceRecord>();
  if (!ids.length) return records;
  const args = [workspaceId, ids];
  const add = (record: Omit<EvidenceRecord, "contentSha256"> & { contentSha256?: string }) =>
    records.set(record.id, { ...record, contentSha256: record.contentSha256 ?? sha256(record.text) });

  const passages = await db.query(
    `SELECT dc.id, dc.content, dc.page_start, d.id AS document_id, d.title, d.flag, dv.id AS version_id, dv.version_number,
            dv.source_file_name, dv.mime_type, dv.ingested_at,
            (SELECT max(version_number) FROM document_versions l WHERE l.document_id = d.id) AS latest
     FROM document_chunks dc
     JOIN document_versions dv ON dv.workspace_id = dc.workspace_id AND dv.id = dc.document_version_id
     JOIN documents d ON d.workspace_id = dv.workspace_id AND d.id = dv.document_id
     WHERE dc.workspace_id = $1 AND dc.id = ANY($2::uuid[])`, args);
  for (const row of passages.rows) {
    // Hash what is stored now, not the hash recorded at upload, so later edits show.
    add({
      id: row.id, sourceType: row.mime_type === "application/pdf" ? "uploaded_pdf" : "text_source", title: row.title, text: row.content,
      documentId: row.document_id, versionId: row.version_id, version: row.version_number, latestVersion: row.latest,
      ...(row.page_start && row.mime_type === "application/pdf" ? { page: row.page_start } : {}),
      ...(row.flag ? { flag: row.flag } : {}),
      fileName: row.source_file_name, recordedAt: row.ingested_at.toISOString()
    });
  }

  const experiments = await db.query("SELECT * FROM experiments WHERE workspace_id = $1 AND id = ANY($2::uuid[])", args);
  for (const row of experiments.rows) {
    const values = (record: Record<string, unknown>) => Object.entries(record).map(([key, value]) => `${key} = ${typeof value === "object" ? JSON.stringify(value) : value}`).join(", ");
    add({
      id: row.id, sourceType: "experiment_record", title: row.title, outcome: row.outcome_status, recordedAt: row.created_at.toISOString(),
      text: [
        `Experiment: ${row.title}.`,
        row.hypothesis && `Hypothesis: ${row.hypothesis}`,
        row.method_summary && `Method: ${row.method_summary}`,
        `Outcome: ${row.outcome_status.replace("_", " ")}.`,
        row.learnings && `What was learned: ${row.learnings}`,
        Object.keys(row.metrics).length > 0 && `Measurements: ${values(row.metrics)}`,
        Object.keys(row.environment).length > 0 && `Setup: ${values(row.environment)}`,
        row.is_synthetic && "This is a synthetic demonstration record."
      ].filter(Boolean).join("\n")
    });
  }

  const findings = await db.query(
    `SELECT f.id, f.statement, f.status, f.created_at,
            (f.evidence_lost_at > coalesce(f.reviewed_at, '-infinity') OR EXISTS (
               SELECT 1 FROM finding_evidence fe JOIN document_chunks c ON c.id = fe.chunk_id
               JOIN document_versions v ON v.id = c.document_version_id JOIN documents d ON d.id = v.document_id
               WHERE fe.finding_id = f.id AND d.flag IN ('retracted', 'concern')
                 AND d.flagged_at > fe.created_at AND d.flagged_at > coalesce(f.reviewed_at, '-infinity'))) IS TRUE AS unsettled
     FROM findings f WHERE f.workspace_id = $1 AND f.id = ANY($2::uuid[])`, args);
  for (const row of findings.rows) {
    add({
      id: row.id, sourceType: "research_finding", title: row.statement.length > 90 ? `${row.statement.slice(0, 88)}…` : row.statement,
      status: row.status, recordedAt: row.created_at.toISOString(), ...(row.unsettled ? { flag: "unsettled" } : {}),
      text: `Finding: ${row.statement}\nAssessed by the team as: ${row.status}.`
    });
  }

  const entities = await db.query("SELECT id, entity_type, canonical_name, created_at FROM research_entities WHERE workspace_id = $1 AND id = ANY($2::uuid[])", args);
  for (const row of entities.rows) {
    add({
      id: row.id, sourceType: "research_entity", title: row.canonical_name, recordedAt: row.created_at.toISOString(),
      text: `${row.entity_type.replace("_", " ")}: ${row.canonical_name}`
    });
  }

  const relations = await db.query(
    `SELECT rr.id, rr.relation_type, rr.created_at, s.canonical_name AS source, t.canonical_name AS target
     FROM research_relations rr
     JOIN research_entities s ON s.id = rr.source_entity_id JOIN research_entities t ON t.id = rr.target_entity_id
     WHERE rr.workspace_id = $1 AND rr.id = ANY($2::uuid[])`, args);
  for (const row of relations.rows) {
    const text = `${row.source} — ${row.relation_type.replace(/_/g, " ").toLowerCase()} — ${row.target}`;
    add({ id: row.id, sourceType: "research_relationship", title: text, text, recordedAt: row.created_at.toISOString() });
  }
  return records;
}

interface Hit { id: string; rank: number; matched: number[]; created_at: Date }

const HITS_PER_KIND = 150;

/**
 * Full-text search tuned for questions people actually type.
 *
 * Any shared term makes a record a candidate; candidates are then scored by how
 * much of the question's *distinctive* wording they cover (rare words count for
 * more). Weak coverage is dropped, so unrelated questions return nothing.
 */
export async function searchEvidence(
  workspaceId: string, query: string, topK = 6, options: { prefix?: boolean; kinds?: SourceType[] } = {}
): Promise<RankedEvidence[]> {
  const db = database();
  const parsed = await db.query<{ lexemes: string[] | null }>("SELECT tsvector_to_array(to_tsvector('english', $1)) AS lexemes", [query.slice(0, 2_000)]);
  const lexemes = (parsed.rows[0]?.lexemes ?? []).slice(0, 48);
  if (!lexemes.length) return [];

  const terms = lexemes.map((lexeme) => `'${lexeme.replace(/\\/g, "\\\\").replace(/'/g, "''")}'${options.prefix ? ":*" : ""}`);
  const wanted = (kinds: SourceType[]) => !options.kinds || kinds.some((kind) => options.kinds!.includes(kind));
  const select = (from: string, vector: string, id: string, created: string, workspace: string, extra = "") => db.query<Hit>(
    `SELECT * FROM (
       SELECT ${id} AS id, ${created} AS created_at, ts_rank(${vector}, $2::tsquery, 1) AS rank,
              ARRAY(SELECT i::int FROM unnest($3::text[]) WITH ORDINALITY AS wanted(term, i) WHERE ${vector} @@ wanted.term::tsquery) AS matched
       FROM ${from} WHERE ${workspace} = $1 AND ${vector} @@ $2::tsquery ${extra}
     ) h ORDER BY cardinality(matched) DESC, rank DESC LIMIT ${HITS_PER_KIND}`,
    [workspaceId, terms.join(" | "), terms]
  );
  const none = Promise.resolve({ rows: [] as Hit[] });

  const [passages, experiments, findings, entities, relations, size] = await Promise.all([
    wanted(["uploaded_pdf", "text_source"]) ? select(
      "document_chunks dc JOIN document_versions dv ON dv.id = dc.document_version_id",
      "dc.search_vector", "dc.id", "dc.created_at", "dc.workspace_id",
      // Superseded text stays readable and citable, but never competes with the current version.
      "AND NOT EXISTS (SELECT 1 FROM document_versions n WHERE n.document_id = dv.document_id AND n.version_number > dv.version_number)"
    ) : none,
    wanted(["experiment_record"]) ? select("experiments e", "e.search_vector", "e.id", "e.created_at", "e.workspace_id") : none,
    wanted(["research_finding"]) ? select("findings f", "f.search_vector", "f.id", "f.created_at", "f.workspace_id") : none,
    wanted(["research_entity"]) ? select("research_entities n", "n.search_vector", "n.id", "n.created_at", "n.workspace_id") : none,
    wanted(["research_relationship"]) ? select(
      "research_relations r JOIN research_entities s ON s.id = r.source_entity_id JOIN research_entities t ON t.id = r.target_entity_id",
      "(s.search_vector || r.search_vector || t.search_vector)", "r.id", "r.created_at", "r.workspace_id") : none,
    db.query<{ total: number }>(
      `SELECT ((SELECT count(*) FROM document_chunks WHERE workspace_id = $1) + (SELECT count(*) FROM experiments WHERE workspace_id = $1) +
               (SELECT count(*) FROM findings WHERE workspace_id = $1) + (SELECT count(*) FROM research_entities WHERE workspace_id = $1))::int AS total`, [workspaceId])
  ]);

  const hits = [passages, experiments, findings, entities, relations].flatMap((result) => result.rows);
  if (!hits.length) return [];
  const total = Math.max(size.rows[0]!.total, hits.length);
  const documentFrequency = lexemes.map((_, index) => hits.filter((hit) => hit.matched.includes(index + 1)).length);
  // A word the workspace has never seen says "not covered here", but is often just phrasing: half weight.
  const weights = documentFrequency.map((df) => Math.log(1 + (total + 1) / (df || total)) * (df ? 1 : 0.5) + (df ? 0 : Math.log(1 + total) * 0.25));
  const allWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const minimumTerms = lexemes.length >= 4 && !options.prefix ? 2 : 1;

  const scored = hits
    .filter((hit) => hit.matched.length >= minimumTerms)
    .map((hit) => ({ hit, relevance: hit.matched.reduce((sum, index) => sum + weights[index - 1]!, 0) / allWeight }))
    .filter(({ relevance }) => relevance >= 0.18)
    .sort((a, b) => (b.relevance + Math.min(b.hit.rank, 1) * 0.2) - (a.relevance + Math.min(a.hit.rank, 1) * 0.2)
      || b.hit.created_at.getTime() - a.hit.created_at.getTime())
    .slice(0, topK);

  const records = await loadEvidence(workspaceId, scored.map(({ hit }) => hit.id));
  return scored.flatMap(({ hit, relevance }) => {
    const record = records.get(hit.id);
    return record ? [{ ...record, relevance: Math.round(relevance * 1000) / 1000, channels: ["full_text"] }] : [];
  });
}
