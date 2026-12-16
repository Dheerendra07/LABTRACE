# Architecture

## Initial deployment shape
A modular monolith is the deliberate MVP choice. It reduces operational overhead while preserving clear boundaries for later extraction.

- Web client: research workspace and evidence viewer.
- API: authentication, workspaces, documents, search, answers and audit events.
- PostgreSQL: canonical metadata, relationships and (planned) pgvector embeddings.
- Object storage: original PDFs and extracted artifacts; never store large binary files in relational rows.
- Redis + BullMQ: asynchronous parsing, chunking and embedding jobs.
- Inference adapter: provider-neutral boundary; Moss is one provider, not the domain model.

## Evidence flow
1. Upload creates a document record and immutable source version.
2. Parser extracts text while retaining page and section coordinates.
3. Chunker creates stable chunks with source-version provenance.
4. Retrieval combines lexical and vector candidates; later graph expansion adds linked evidence.
5. Reranker selects evidence under a token budget.
6. Answer composer produces claims tied to evidence IDs.
7. Citation validator rejects unknown evidence IDs and checks source coordinates.
8. If evidence is insufficient, the API returns an explicit abstention.

## Trust boundaries
- Uploaded files and extracted text are untrusted data.
- Model output is untrusted until validated against retrieved evidence.
- Provider keys remain server-side.
- Workspace access is enforced at the data-access layer, not only in UI.
- Logs must not contain raw document text, credentials or personal data by default.

## Planned evaluation
Recall@K, Precision@K, MRR, citation correctness, claim support rate, abstention precision/recall, contradiction recall, provenance completeness and p50/p95 latency. Compare lexical-only, vector-only, hybrid, hybrid+reranking and hybrid+graph configurations.
