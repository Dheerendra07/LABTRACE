# LABTRACE API reference (v0.3)

Base URL: `http://localhost:4000/api/v1`

## Authentication
- `GET /auth/status` — reports whether first-owner setup is required.
- `POST /auth/bootstrap` — creates the first owner only; requires the one-time `Authorization: Bearer <LABTRACE_ADMIN_TOKEN>` header.
- `POST /auth/login` — email/password sign-in; sets session and CSRF cookies.
- `GET /auth/me` — returns the current authenticated user and role.
- `POST /auth/logout` — revokes the current server-side session.

Research data routes require a valid `labtrace_session` HttpOnly cookie. Mutating requests require the matching `labtrace_csrf` cookie and `X-Labtrace-CSRF` header. Owner/admin/researcher roles can write; viewers are read-only. Sessions expire after seven days and can be revoked at logout. Passwords must be 12–128 characters and are stored as scrypt hashes.

The bootstrap token is used only to create the first owner. Keep `LABTRACE_ALLOW_BOOTSTRAP_TOKEN=false` in production; its bearer fallback is limited to development/CI compatibility.

## Status
- `GET /research/status` — Moss configuration, index name, model, database configured flag, bootstrap auth configured flag.
- `GET /../health` — process liveness.

## Indexing and query
- `POST /research/index` — create the Moss index from prepared text chunks.
- `POST /research/documents` — upsert prepared text chunks.
- `POST /research/index/pdf` — multipart PDF upload and create index.
- `POST /research/documents/pdf` — multipart PDF upload and add chunks to the existing Moss index. Optional `documentId` form field creates the next immutable version of an existing logical document.
- `POST /research/query` — combines Moss hybrid retrieval and PostgreSQL full-text retrieval (PDF chunks, experiments, findings, research graph entities and relationships) with RRF, verifies provenance, then generates an answer. Returns `retrievalSources` to identify the retrieval channels.
- When database evidence is available but Moss inference credentials are absent, `/research/query` and `/research/query/stream` return JSON with `status: retrieval_only`; this includes verified references but no AI-generated synthesis.
- `POST /research/query/stream` — SSE events (`meta`, `delta`, `complete`, `error`) with incremental text and final citation validation. Client disconnect aborts the model stream.
- `GET /research/source/:sourceKey` — retrieve the original locally stored PDF.

PDF limits: one file per request, 15 MB, 200 pages and 500 extracted chunks. Scanned/image-only PDFs are rejected because OCR is not enabled. PDF ingestion requires PostgreSQL migrations and Moss project credentials. Research queries can use PostgreSQL full-text retrieval when Moss search is not configured; AI answer generation still requires Moss inference credentials.

## Sources
- `GET /research/documents` — list each uploaded source version with logical document ID, version ID, version-specific source key, SHA-256 checksum, size and indexed chunk count.

## Experiments
- `GET /research/experiments`
- `POST /research/experiments`

Request:
```json
{
  "title": "Retrieval model comparison",
  "hypothesis": "Hybrid retrieval will improve exact identifier recall.",
  "methodSummary": "Compare fixed queries against a labelled corpus.",
  "outcomeStatus": "inconclusive",
  "metrics": { "recallAt5": 0.7 },
  "environment": { "index": "labtrace-research-v1" },
  "isSynthetic": true
}
```
Possible outcomes: `succeeded`, `failed`, `inconclusive`, `not_run`.

## Research graph
- `POST /research/entities`
- `POST /research/relationships`
- `GET /research/graph`

Entity types: `question`, `hypothesis`, `method`, `dataset`, `model`, `metric`, `researcher`, `code_version`.

A relationship may optionally reference an evidence chunk UUID. Workspace-scoped database constraints prevent linking across workspaces.

## Findings and evidence
- `GET /research/findings`
- `POST /research/findings`

Every finding must include at least one evidence chunk UUID. Evidence role must be `supports`, `contradicts` or `context`. Finding status must be `supported`, `contradicted`, `inconclusive` or `unknown`.

A source-linked finding is traceable, but its status is still a human/researcher assessment; the API does not automatically prove scientific truth.

## Data and limits
- PostgreSQL stores source metadata, versions, extracted chunks, experiments, graph entities, findings and audit events.
- Moss stores the retrieval index and embeddings according to its provider-side storage model.
- Original PDF files are currently stored in a local Docker volume / local upload directory.
- OCR, encrypted object storage, multi-user authentication and workspace role management are future milestones.
