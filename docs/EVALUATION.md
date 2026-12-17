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

## Limitations
- The initial seven queries are a small smoke benchmark, not a scientifically representative evaluation.
- Expected IDs are manually authored.
- These metrics evaluate retrieval only, not answer correctness or citation entailment.
- Report the index name, corpus revision, Moss SDK version, model/index settings and date with any measured results.
- Do not claim performance or quality results until the scripts have actually been run and the output archived.
