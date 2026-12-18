# LABTRACE
### Evidence-aware research intelligence

LABTRACE turns research papers, experiment records, datasets and lab notes into a traceable research workspace. It preserves uncertainty and lets researchers inspect the sources behind generated answers.

> Current status: protected PDF ingestion, versioned source records, Moss hybrid retrieval/inference, citation provenance checks, research-memory APIs and the researcher console are implemented. Live Moss validation still requires server-side credentials and an executed smoke test.

## Core principles
- Evidence before fluency: factual answers must use retrieved source passages.
- Traceable claims: preserve source ID, title, page and version metadata.
- Uncertainty is data: distinguish supported, contradicted, inconclusive and unknown.
- Negative knowledge matters: failed and inconclusive experiments remain searchable.
- No fabricated citations: model-generated citation labels are checked against retrieved records.
- One research memory: questions can retrieve uploaded paper passages, experiment outcomes and saved findings.
- Provider credentials stay server-side.

## Stack
- Node.js + TypeScript + Express
- Moss JavaScript SDK: `@moss-js/moss` (MossClient retrieval + MossInference)
- PostgreSQL + pgvector (canonical source versions, page chunks, experiments, findings, graph and audit records; PostgreSQL full-text retrieval)
- Reciprocal Rank Fusion (RRF) combines PostgreSQL results with Moss hybrid search
- Redis + BullMQ (asynchronous ingestion planned)
- Private S3-compatible object storage for original PDFs (AWS Signature V4; bucket credentials remain server-side)

## Quick start
1. Install Node.js 20.9+.
2. Copy `.env.example` to `.env`.
3. Set `LABTRACE_ADMIN_TOKEN` to a one-time bootstrap secret (at least 32 characters), `POSTGRES_PASSWORD`, and optionally `MOSS_PROJECT_ID` / `MOSS_PROJECT_KEY`.
4. Run `npm install`.
5. Start PostgreSQL with pgvector and set `DATABASE_URL`.
6. Run `npm run db:migrate:dev` to apply migrations.
7. Run `npm run dev`.
8. Check `GET /health` and `GET /api/v1/research/status`.
9. Open the researcher console at `http://localhost:4000/console/`.

Never commit `.env` or put project credentials in frontend code, issue text or logs.

## Account access
On first run, open `/console/` and choose the first-owner setup. The one-time `LABTRACE_ADMIN_TOKEN` is exchanged for an owner account; the password is stored as a scrypt hash. Later access uses email/password sign-in and a server-side, revocable seven-day session in an HttpOnly cookie. Mutating browser requests include a CSRF token. Research write APIs require an owner, admin or researcher role; viewers are read-only. The bootstrap token is not used for normal research requests. `LABTRACE_ALLOW_BOOTSTRAP_TOKEN` is a development/CI-only compatibility option and must remain false in production.

## Research console
Open `/console/` for the researcher desk. It checks API/Moss status, uploads page-aware PDFs, lets researchers query evidence and manage experiments, findings and graph relationships. Retrieval combines Moss hybrid search with PostgreSQL full-text search across source chunks, experiments, saved findings and graph entities/relationships using Reciprocal Rank Fusion.

## Research API
Research-data routes require an authenticated session cookie. The first-owner bootstrap endpoint alone uses `Authorization: Bearer <LABTRACE_ADMIN_TOKEN>`; after owner creation, that token is no longer used for normal research access. Original PDF object keys are namespaced by workspace UUID and source UUID.

### Create an index with initial documents
`POST /api/v1/research/index`

```json
{
  "documents": [
    {
      "id": "paper-a-page-3",
      "text": "A source passage from an AI/ML paper...",
      "metadata": {
        "title": "Example Paper A",
        "page": "3",
        "source": "https://example.org/paper-a"
      }
    }
  ]
}
```

### Create the first index from a PDF
`POST /api/v1/research/index/pdf` as `multipart/form-data` with a `file` field. The parser accepts one PDF up to 15 MB and 200 pages, stores the original in a private S3-compatible bucket in production (workspace-scoped object key), extracts page-aware text, chunks it, and creates the Moss index. In development/test it can use local storage. Production PDF uploads are disabled until private object storage is fully configured. Scanned/image-only PDFs are rejected because OCR is not enabled.

### Add another PDF to the existing index
`POST /api/v1/research/documents/pdf` using the same `file` field. This parses and upserts page chunks into the existing index.

Original PDF retrieval: `GET /api/v1/research/source/:sourceKey` (authenticated session; the server resolves the private object key within the active workspace and streams the file without exposing bucket URLs).

### Add or update documents
`POST /api/v1/research/documents`

Uses Moss upsert semantics for the configured index. Each document ID should be stable and source-specific (for example, include document version and chunk ordinal).

### Query evidence and generate an answer
RAG first retrieves from Moss hybrid search and PostgreSQL full-text memory (PDF chunks, experiment records and findings), then merges rankings with RRF. Every database result is checked against its canonical stored record before it reaches the model. When Moss inference credentials are unavailable but PostgreSQL evidence exists, the API returns a clearly labelled `retrieval_only` response with source references rather than inventing an AI answer.

- `POST /api/v1/research/query` — non-streaming JSON response.
- `POST /api/v1/research/query/stream` — Server-Sent Events. Emits `meta`, incremental `delta`, then `complete` with the final citation validation. Client disconnect cancels the Moss stream.

Both routes use the same source-provenance and checksum verification. The researcher console uses the streaming endpoint.

`POST /api/v1/research/query`

```json
{ "question": "What does the source report about retrieval quality?", "topK": 6 }
```

The response includes the generated answer, recognized citation labels, retrieved evidence references, retrieval latency, model ID and a warning when the model does not cite a known label.

### Research memory APIs
- `GET /api/v1/research/documents` — list persisted PDF sources, indexed chunks and per-version Moss sync state.
- `POST /api/v1/research/documents/:versionId/moss-sync` — retry Moss index synchronization for one source version after configuring provider credentials.
- `GET /api/v1/research/experiments`, `POST /api/v1/research/experiments` — record and list outcomes.
- `POST /api/v1/research/entities`, `POST /api/v1/research/relationships`, `GET /api/v1/research/graph` — build and inspect the research graph.
- `GET /api/v1/research/findings`, `POST /api/v1/research/findings` — store claims linked to exact evidence chunk UUIDs.

### Status
`GET /api/v1/research/status` reports whether server credentials, bootstrap protection, database connectivity and original-file storage mode are configured. It does not expose credential values.

See [Private Object Storage setup](docs/PRIVATE-OBJECT-STORAGE.md) for AWS S3, Cloudflare R2 and MinIO-compatible deployment configuration.

## Important limitations
- The account/session layer now supports first-owner bootstrap, scrypt password hashes, HttpOnly sessions, CSRF checks and owner/admin/researcher/viewer roles. It is still a single-default-workspace prototype: invitations, MFA, user administration screens and multiple workspaces are not yet implemented. Do not treat it as production-ready without a security review.
- Moss indexing and inference require configured project credentials and may consume account quota.
- PDF text extraction, page-aware Moss indexing and immutable database-backed document versions are implemented. Source originals remain in local server storage in this prototype; encrypted object storage and backup/retention controls are future milestones.
- A recognized citation proves only that the label maps to a retrieved source record. It does not prove that the source scientifically validates the claim.
- Moss live inference still requires owner-provided server credentials and a manually run smoke test. PostgreSQL retrieval is exercised by synthetic CI benchmarks; no production penetration test or privacy review has been completed.

## Synthetic demo workspace
After database migrations, run `npm run seed:db-demo` to add clearly labelled synthetic experiment outcomes (including failed and inconclusive) and a small research graph. This does not call Moss. To create the synthetic retrieval index, separately run `npm run seed:demo` (this calls Moss and may consume account quota).

## Retrieval benchmark
See [docs/EVALUATION.md](docs/EVALUATION.md). CI seeds only clearly labelled synthetic records and executes the PostgreSQL RAG benchmark on its ephemeral test database; it does not call Moss. The demo corpus is synthetic; benchmark scripts run only when explicitly invoked and may consume Moss quota.

## Tests
- `npm run build`
- `npm test`

## Research integrity
Use openly licensed/public research material or data you are authorized to process. Synthetic experiment records must be labelled synthetic and never represented as real findings.


## Architecture and scale planning

- [Target architecture for 10M registered accounts](docs/ARCHITECTURE-AT-SCALE.md) — target workload assumptions, control/data/evidence planes, tenant isolation, ingestion and RAG pipelines, reliability, security, cost and deployment maturity.
- [Implementation roadmap and release gates](docs/SCALING-ROADMAP.md) — verified preview baseline, current blockers and the phased delivery plan.

The architecture describes a target design, not current capacity. Large-scale claims require dated load-test and recovery evidence.
