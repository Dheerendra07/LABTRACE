# LABTRACE
### Evidence-aware research intelligence

LABTRACE turns research papers, experiment records, datasets and lab notes into a traceable research workspace. It is designed to answer research questions with evidence, preserve uncertainty and make it possible to inspect where every claim came from.

> Status: foundation scaffold. Database ingestion, retrieval, evaluation and live Moss inference are not yet implemented.

## Product principles
- **Evidence before fluency:** generated answers must be supported by retrievable source passages.
- **Traceable claims:** preserve document, page/section, version and chunk provenance.
- **Uncertainty is data:** distinguish supported, contradicted, inconclusive and unknown findings.
- **Negative knowledge matters:** failed and inconclusive experiments remain searchable.
- **No fabricated citations:** citations are resolved from stored evidence, never invented by the model.
- **Provider independence:** inference is accessed through a typed adapter; provider credentials stay server-side.

## Initial stack
- Node.js + TypeScript + Express
- PostgreSQL + pgvector (planned)
- Redis + BullMQ (planned for ingestion jobs)
- Object storage for source files (planned)
- Moss Inference adapter (pending verified API contract)

## Getting started
1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env` and set required values.
3. Run `npm install`.
4. Run `npm run dev`.
5. Check `GET /health`.

## Commands
- `npm run dev` — local development
- `npm run build` — TypeScript build
- `npm start` — run compiled server
- `npm test` — test suite

## Current API
- `GET /health` — process liveness and service identity

## Roadmap
1. Foundation, configuration and test harness
2. PostgreSQL schema, migrations and workspace model
3. Document upload, parsing and provenance-aware chunking
4. Hybrid retrieval (lexical + vector) and reranking
5. Evidence packs, claim-level citations and abstention
6. Research graph and contradiction / uncertainty tracking
7. Moss inference adapter after endpoint, auth and request/response schema verification
8. Evaluation corpus and reproducible benchmark report

## Security
Never commit `.env`, API keys, private papers, participant data or research data. Use synthetic records for demos unless a dataset is explicitly licensed and approved. Treat uploaded documents as untrusted input.

## Scientific integrity
A valid source link is not proof that a scientific claim is true. LABTRACE records provenance and evidence relationships; it does not certify scientific truth. Benchmark results must be measured and reported with dataset, split, configuration and limitations.

## License
License to be selected before public release.
