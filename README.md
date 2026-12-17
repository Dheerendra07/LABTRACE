# LABTRACE
### Evidence-aware research intelligence

LABTRACE turns research papers, experiment records, datasets and lab notes into a traceable research workspace. It preserves uncertainty and lets researchers inspect the sources behind generated answers.

> Current status: API foundation and protected Moss indexing/query vertical slice are in the repository. A live Moss request still requires server-side credentials and must be smoke-tested in the deployment environment.

## Core principles
- Evidence before fluency: factual answers must use retrieved source passages.
- Traceable claims: preserve source ID, title, page and version metadata.
- Uncertainty is data: distinguish supported, contradicted, inconclusive and unknown.
- Negative knowledge matters: failed and inconclusive experiments remain searchable.
- No fabricated citations: model-generated citation labels are checked against retrieved records.
- Provider credentials stay server-side.

## Stack
- Node.js + TypeScript + Express
- Moss JavaScript SDK: `@moss-js/moss` (MossClient retrieval + MossInference)
- PostgreSQL + pgvector (relational research records planned)
- Redis + BullMQ (asynchronous ingestion planned)
- Object storage for original research sources (planned)

## Quick start
1. Install Node.js 20.9+.
2. Copy `.env.example` to `.env`.
3. Set `MOSS_PROJECT_ID`, `MOSS_PROJECT_KEY`, and a strong `LABTRACE_ADMIN_TOKEN`.
4. Run `npm install`.
5. Run `npm run dev`.
6. Check `GET /health` and `GET /api/v1/research/status`.

Never commit `.env` or put project credentials in frontend code, issue text or logs.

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

### Add or update documents
`POST /api/v1/research/documents`

Uses Moss upsert semantics for the configured index. Each document ID should be stable and source-specific (for example, include document version and chunk ordinal).

### Query evidence and generate an answer
`POST /api/v1/research/query`

```json
{ "question": "What does the source report about retrieval quality?", "topK": 6 }
```

The response includes the generated answer, recognized citation labels, retrieved evidence references, retrieval latency, model ID and a warning when the model does not cite a known label.

### Status
`GET /api/v1/research/status` reports whether server credentials and bootstrap protection are configured. It does not expose credential values.

## Important limitations
- These endpoints use a temporary server-to-server bootstrap token, not end-user authentication. Do not expose this API directly to untrusted users; add proper sessions and workspace authorization before public deployment.
- Moss indexing and inference require configured project credentials and may consume account quota.
- The current indexing API accepts prepared text chunks; PDF parsing, document upload, immutable source versions and project-level RBAC are future milestones.
- A recognized citation proves only that the label maps to a retrieved source record. It does not prove that the source scientifically validates the claim.
- The project has not yet completed live integration testing, a reproducible benchmark or production security review.

## Tests
- `npm run build`
- `npm test`

## Research integrity
Use openly licensed/public research material or data you are authorized to process. Synthetic experiment records must be labelled synthetic and never represented as real findings.
