# Data model and tenancy rules

The initial schema lives in `database/migrations/001_initial_schema.sql`.

## Core records
- Workspace and membership: tenant boundary and role assignment.
- Document and document version: logical source plus immutable ingested versions.
- Document chunk: extracted passage with page, section, checksum and optional embedding.
- Research entity and relation: graph nodes and evidence-linked edges.
- Finding and finding evidence: claim status plus explicit supporting, contradicting or contextual passages.
- Experiment: structured outcomes, including failed and inconclusive runs; synthetic demo data is explicitly labelled.
- Audit event: append-oriented record of important user actions.

## Required application invariants
1. Every read and write is scoped by an authorized workspace membership.
2. Never trust a workspace ID supplied by the client without checking membership and role.
3. Source versions are immutable; re-ingestion creates a new version.
4. A citation must point to a chunk whose version resolves to a document and source location.
5. Embeddings are tagged with their model. Changing embedding model requires re-embedding or a separately versioned embedding store.
6. Model-generated relations/findings remain proposed until validated or accepted by a user.
7. Audit metadata must not contain document bodies, secrets or credentials.

## Migration note
The current embedding column is `vector(1536)` for the first planned embedding profile. Confirm the selected embedding model's output dimension before applying this migration to a production database. If dimensions differ, change the migration before first deployment; do not silently truncate vectors.
