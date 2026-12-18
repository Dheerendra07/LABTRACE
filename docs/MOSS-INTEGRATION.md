# Moss integration: current implementation

LABTRACE uses the official Node SDK `@moss-js/moss`.

## Two responsibilities in one SDK
- `MossClient`: creates a project index, adds/upserts source chunks, loads the index and performs hybrid search.
- `MossInference`: generates the research answer from the retrieved evidence pack using `moss/fastlane-1`.

## Server-side configuration
- `MOSS_PROJECT_ID`
- `MOSS_PROJECT_KEY`
- `MOSS_INDEX_NAME` (default: `labtrace-research-v1`)
- `MOSS_MODEL` (default: `moss/fastlane-1`)
- `LABTRACE_ADMIN_TOKEN` (at least 32 random characters)

Never put these values in browser code or Git history.

## Request flow
1. Authorized server request creates the initial index or upserts documents.
2. MossClient loads the configured index and retrieves top-k candidates using a hybrid alpha setting.
3. LABTRACE assigns temporary citation labels E1...En to the retrieved passages.
4. MossInference receives the question, evidence text and strict grounding instructions.
5. The API extracts only citation labels present in the retrieved set and reports unrecognized labels.
6. The API returns the answer, citations, retrieved evidence and retrieval latency.

## Manual smoke test
Use only a local terminal or trusted deployment environment. Do not paste secrets into chat.

1. Configure all environment values in a local `.env` or deployment secret manager.
2. Create the index by posting prepared source chunks to `/api/v1/research/index`.
3. Query it through `/api/v1/research/query`.
4. Verify the response's citation source IDs and page metadata against the original documents.
5. Record request ID, model, retrieval latency, inference latency (to be added) and actual usage from the Moss dashboard.

## Durable indexing behaviour

PostgreSQL source versions/chunks and the private original-file store are canonical. Moss indexing is an optional secondary synchronization step:
- If Moss is configured and indexing succeeds, the source version is marked `synced`.
- If Moss is not configured, the version remains `pending` and PostgreSQL full-text retrieval remains usable.
- If Moss indexing fails, the PDF and PostgreSQL chunks are kept; the version is marked `failed`.
- The Source Library exposes the state and a researcher can retry with `POST /api/v1/research/documents/:versionId/moss-sync`.

This is durable state plus a manual retry path, not an automatic background worker. An outbox dispatcher, retry schedule and dead-letter queue remain future work.

## Known limitations
- Selectable-text PDF parsing and page-aware chunk extraction are implemented in the API upload routes. Uploads are capped at 15 MB, 200 pages and 500 chunks. Scanned/image-only PDFs are rejected because OCR is not enabled. DOCX ingestion is not implemented.
- Citation validation checks label membership, not semantic entailment. A future verifier must check each claim against its supporting source and allow abstention.
- The bootstrap token is not a replacement for application authentication or workspace-level access control.
- Moss inference quota and project limits must be checked in the provider dashboard.


## Manual live smoke test

A manual-only GitHub Actions workflow exists at **Actions → Moss Live Smoke Test → Run workflow**.

Before running it, add two GitHub Actions repository secrets:
- `MOSS_PROJECT_ID`
- `MOSS_PROJECT_KEY`

The workflow creates or updates one dedicated `labtrace-smoke-test` index with a clearly labelled synthetic record, checks that Moss retrieval returns it, then makes one short inference request. It prints retrieval/inference timings and usage returned by the SDK.

This live workflow is not part of normal CI and is not scheduled. Running it makes real Moss API calls and may consume account quota. Do not run it unless you have reviewed the usage limits in your Moss dashboard. Never place the values in source files, workflow YAML, issues or chat.
