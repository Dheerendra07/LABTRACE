# MVP scope

## Primary user
A researcher or student who needs to search across papers, experiment records and notes without losing the context behind a finding.

## MVP capabilities
- Create a private research workspace.
- Register papers and source versions.
- Extract page-aware text and create provenance-linked chunks.
- Search using lexical and vector retrieval.
- Ask a question and receive an evidence pack with source/page references.
- Mark findings as supported, contradicted, inconclusive or unknown.
- Preserve failed and inconclusive experiments as first-class records.
- Abstain when retrieved evidence does not support a reliable answer.

## Explicitly out of scope for first MVP
- Autonomous scientific discovery claims.
- Automatic publication or peer-review decisions.
- Multi-agent orchestration.
- Microservices and multi-region deployment.
- Unverified live Moss API calls.

## Demo corpus
Use openly licensed/public AI/ML papers and clearly labelled synthetic experiment records. Record source URL, license, retrieval date and document checksum. Do not imply synthetic records are real experiments.

## Acceptance gates
- Every displayed citation resolves to an ingested source version and location.
- Model cannot introduce a citation ID absent from the evidence pack.
- Workspace scoping is tested for every document/search endpoint.
- Unsupported questions produce abstention rather than confident invention.
- Evaluation results include corpus, queries, configuration and limitations.
