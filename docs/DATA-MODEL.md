# Data model and tenancy rules

The schema is built by `database/migrations/`, in order, starting with `001_initial_schema.sql`.

## Core records
- Workspace and membership: tenant boundary and role assignment.
- Document and document version: logical source plus immutable ingested versions.
- Document chunk: extracted passage with page, section, checksum and optional embedding. PostgreSQL full-text search reads canonical chunk content; Moss stores the hybrid retrieval index.
- Research entity and relation: graph nodes and evidence-linked edges. Canonical entity names/types and relationship types/connected entity names also participate in indexed PostgreSQL full-text RAG.
- Finding and finding evidence: claim status plus explicit supporting, contradicting or contextual passages.
- Experiment: structured outcomes, including failed and inconclusive runs; synthetic demo data is explicitly labelled. Experiments participate in PostgreSQL full-text RAG.
- Finding: a researcher-assessed statement with an explicit status and evidence links; findings also participate in PostgreSQL full-text RAG.
- Paper details: DOI, authors, year, venue and current flag, on the document. One DOI per workspace.
- Source notice: each retraction, concern, correction or new version a registry reported, with its own DOI and date.
- Experiment revision: the previous values of every field an edit changed, who changed it and when.
- Source file: the original upload, byte for byte, one per document version.
- Answer: a saved question and answer with its evidence snapshot and receipt.
- Registry answer (`registry_works`, `registry_matches`): what Crossref or DataCite last said about a DOI, and which paper a printed reference turned out to be, keyed by a digest. Public metadata, shared by everyone, and cleared after 45 to 180 days. Never who asked.
- Retraction record (`retraction_records`): one line of the Retraction Watch list. `data_syncs` holds when it was last fetched and who may fetch it next.
- Publication: a person's own paper. It belongs to the account, not to a workspace, so it is not part of a workspace export and goes when the account is deleted.
- Example workspace: an ordinary workspace marked `is_example`, holding invented records. One per person, and not counted towards the workspace limit.
- Rate limit: a counter with an expiry, keyed by a limit's name and a hash of who it applies to.
- Audit event: hash-chained record of important user actions.

## Retrieval invariants
1. Moss and PostgreSQL retrieval are combined by Reciprocal Rank Fusion rather than comparing raw scores from different systems.
2. PostgreSQL-returned source chunks, experiments and findings are reloaded from canonical rows and compared with their canonical text before answer generation.
3. Search providers return ids only. Ids without a row in the same workspace are discarded, with no exceptions.
4. When Moss inference is unavailable, the API may return verified retrieval results but must not imply an AI synthesis was generated.

## Required application invariants
1. Every read and write is scoped by an authorized workspace membership.
2. Never trust a workspace ID supplied by the client without checking membership and role.
3. Source versions are immutable; re-ingestion creates a new version.
4. A citation must point to a chunk whose version resolves to a document and source location.
5. Embeddings are tagged with their model. Changing embedding model requires re-embedding or a separately versioned embedding store.
6. Model-generated relations/findings remain proposed until validated or accepted by a user.
7. Experiments and findings carry a `revision`. A change made from an older one is refused.
8. Audit metadata must not contain document bodies, secrets or credentials.

## Embeddings
The `embedding` column is reserved and not filled yet; semantic search currently uses Moss.

The current embedding column is `vector(1536)` for the first planned embedding profile. Confirm the selected embedding model's output dimension before applying this migration to a production database. If dimensions differ, change the migration before first deployment; do not silently truncate vectors.
