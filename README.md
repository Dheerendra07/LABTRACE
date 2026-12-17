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
- Object storage for original research sources (planned)

## Quick start
1. Install Node.js 20.9+.
2. Copy `.env.example` to `.env`.
3. Set `MOSS_PROJECT_ID`, `MOSS_PROJECT_KEY`, and a strong `LABTRACE_ADMIN_TOKEN`.
4. Run `npm install`.
5. Start PostgreSQL with pgvector and set `DATABASE_URL`.
6. Run `npm run db:migrate:dev` to apply migrations.
7. Run `npm run dev`.
8. Check `GET /health` and `GET /api/v1/research/status`.
9. Open the researcher console at `http://localhost:4000/console/`.

Never commit `.env` or put project credentials in frontend code, issue text or logs.

## Research console
Open `/console/` for the dark research desk. It checks API/Moss status, accepts a per-tab bootstrap token, uploads a PDF to the configured index and submits evidence questions. Retrieval combines Moss hybrid search with PostgreSQL full-text search over source chunks, experiments, saved findings and research graph entities using Reciprocal Rank Fusion. The token is held in JavaScript memory only; it is not persisted in localStorage/sessionStorage. The console does not replace proper user authentication.

## Research API
All bootstrap/indexing/query operations require `Authorization: Bearer <LABTRACE_ADMIN_TOKEN>`.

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
`POST /api/v1/research/index/pdf` as `multipart/form-data` with a `file` field. The parser accepts one PDF up to 15 MB and 200 pages, stores the original in the configured local upload directory, extracts page-aware text, chunks it, and creates the Moss index. Scanned/image-only PDFs are rejected because OCR is not enabled.

### Add another PDF to the existing index
`POST /api/v1/research/documents/pdf` using the same `file` field. This parses and upserts page chunks into the existing index.

Original PDF retrieval: `GET /api/v1/research/source/:sourceKey` (same bearer-token protection).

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
- `GET /api/v1/research/documents` — list persisted PDF sources and indexed chunks.
- `GET /api/v1/research/experiments`, `POST /api/v1/research/experiments` — record and list outcomes.
- `POST /api/v1/research/entities`, `POST /api/v1/research/relationships`, `GET /api/v1/research/graph` — build and inspect the research graph.
- `GET /api/v1/research/findings`, `POST /api/v1/research/findings` — store claims linked to exact evidence chunk UUIDs.

### Status
`GET /api/v1/research/status` reports whether server credentials and bootstrap protection are configured. It does not expose credential values.

## Important limitations
- These endpoints use a temporary server-to-server bootstrap token, not end-user authentication. Do not expose this API directly to untrusted users; add proper sessions and workspace authorization before public deployment.
- Moss indexing and inference require configured project credentials and may consume account quota.
- PDF text extraction, page-aware Moss indexing and immutable database-backed document versions are implemented. Source originals remain in local server storage in this prototype; encrypted object storage and backup/retention controls are future milestones.
- A recognized citation proves only that the label maps to a retrieved source record. It does not prove that the source scientifically validates the claim.
- The project has not yet completed live integration testing, a reproducible benchmark or production security review.

## Synthetic demo workspace
After database migrations, run `npm run seed:db-demo` to add clearly labelled synthetic experiment outcomes (including failed and inconclusive) and a small research graph. This does not call Moss. To create the synthetic retrieval index, separately run `npm run seed:demo` (this calls Moss and may consume account quota).

## Retrieval benchmark
See [docs/EVALUATION.md](docs/EVALUATION.md). CI seeds only clearly labelled synthetic records and executes the PostgreSQL RAG benchmark on its ephemeral test database; it does not call Moss. The demo corpus is synthetic; benchmark scripts run only when explicitly invoked and may consume Moss quota.

## Tests
- `npm run build`
- `npm test`

## Research integrity
Use openly licensed/public research material or data you are authorized to process. Synthetic experiment records must be labelled synthetic and never represented as real findings.
