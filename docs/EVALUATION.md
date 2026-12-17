# Retrieval evaluation

## Demo corpus
`seed-documents.json` contains synthetic AI/ML research records. They are deliberately labelled synthetic in both text and metadata. They are not real publications or laboratory observations.

## Reproduce
1. Configure `MOSS_PROJECT_ID` and `MOSS_PROJECT_KEY` in a local `.env`.
2. Set `MOSS_INDEX_NAME=labtrace-research-demo-v1` if you want an isolated demo index.
3. Run `npm run seed:demo` once to create the index.
4. Run `npm run benchmark:retrieval` to measure retrieval against the fixed questions and expected document IDs.

Both commands make live requests to the configured Moss project and may consume account quota. They are not run automatically by CI.

## Metrics
- Recall@5: fraction of expected relevant document IDs found in the top five.
- MRR: mean reciprocal rank of the first expected relevant document.
- p50/p95 retrieval latency: percentiles of the SDK-reported retrieval latency.
- Alpha comparison: keyword-only (`0`), hybrid (`0.65`) and semantic-only (`1.0`) retrieval. The Moss SDK blends intermediate values using Reciprocal Rank Fusion.

## Application retrieval architecture
The live application combines two ranked lists:
- Moss hybrid search over the configured Moss index.
- PostgreSQL full-text search over canonical PDF chunks, experiment records, saved findings and research graph entities.

The two lists are merged with Reciprocal Rank Fusion (RRF), which uses rank positions instead of comparing raw scores from different systems. Every PostgreSQL candidate is checked again against its canonical row and chunk hash before generation. The standalone benchmark script currently measures Moss keyword/hybrid/semantic modes on the synthetic corpus; it does **not yet** benchmark the full Moss+PostgreSQL fusion path. A separate judged dataset is required before making quality claims about the combined retriever.

## Baseline interpretation
The experiment is designed to show whether the hybrid configuration improves ranking on this fixed query set relative to keyword-only and semantic-only modes. Do not assume the hybrid mode must win: a valid result may show that a baseline is better for this corpus. Keep the same index, query set, top-k and project settings across comparisons.

## Limitations
- The initial seven queries are a small smoke benchmark, not a scientifically representative evaluation.
- Expected IDs are manually authored.
- These metrics evaluate retrieval only, not answer correctness or citation entailment.
- Report the index name, corpus revision, Moss SDK version, model/index settings and date with any measured results.
- Do not claim performance or quality results until the scripts have actually been run and the output archived.


## PostgreSQL RAG benchmark

After migrations, run:
```bash
npm run seed:db-demo
npm run benchmark:postgres-rag
```

The benchmark runs six fixed questions against the synthetic experiment, research entity and relationship records. It reports Recall@5, MRR and p50/p95 latency. It does not call Moss and does not consume Moss project quota. GitHub CI runs this benchmark against a fresh ephemeral pgvector/PostgreSQL service after seeding the synthetic records.

The benchmark currently measures PostgreSQL full-text retrieval only. It does not yet provide a judged answer-quality benchmark or measured end-to-end Moss + PostgreSQL fusion results. Those require a larger labelled corpus, expected passage sets, relevance judgments and a live configured Moss index.
