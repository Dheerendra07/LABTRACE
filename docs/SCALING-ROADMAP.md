# LABTRACE implementation roadmap and release gates

A green Render liveness check only proves that the Node process is responding. It does not prove authentication, database migrations, Moss inference or document ingestion work.

## Status at version 1.3

Done: open accounts with separate workspaces, recovery and deletion, originals kept in the database, migrations on start, operation without Moss, evidence drift, receipts, tamper-evident history, retraction checks, open reference checks with a local Retraction Watch list, own papers and declarations, safe concurrent edits, shared rate limits and integration tests for workspace separation.

Before relying on a deployment:

- [ ] The web service has a `DATABASE_URL`, and `/health/ready` answers 200.
- [ ] The database is on a plan that doesn't expire.
- [ ] A backup has been restored successfully at least once.
- [ ] If Moss is wanted: credentials are set and the manual smoke workflow passes.

## Next, once researchers ask for it

- Zotero import, sign-in with ORCID, export to Zenodo.
- University sign-in through INFED/eduGAIN and a view for research offices. Both need an institution as a partner.
- An email provider, for verified addresses and notices by mail.

PostgreSQL stays. See [Why PostgreSQL](ARCHITECTURE.md#why-postgresql).

## Phase 1 — Product-quality MVP

Pass explicit workspace context through every service/repository method; add cross-workspace tests for all endpoints; private object storage with encryption/versioning/signed URLs/lifecycle; idempotent ingestion jobs; malware scanning and controlled OCR; source retry/cancel/reprocess/archive/delete; account recovery and privileged MFA; audit export/retention/deletion; PostgreSQL + fake-provider end-to-end tests.

**Release gate:** tenant isolation, storage durability, restore test, auth/security review and evidence/citation tests pass.

## Phase 2 — Team scale

Add transactional outbox + durable queue; separate API, extraction, indexing and inference workers; dead-letter handling/retry budgets/per-tenant concurrency; provider gateway with timeouts/budgets/retrieval-only fallback; OpenTelemetry and dashboards; HA PostgreSQL + pooler; keyset pagination; load-test metadata, ingestion and inference separately.

**Release gate:** measured throughput/latency, no tenant leakage, queue recovery, provider outage and DB failover rehearsals.

## Phase 3 — Growth architecture

Benchmark PostgreSQL FTS + pgvector against dedicated search/vector options; partition only when telemetry justifies it; read replicas; tenant home-region routing/object replication; workspace quotas and cost attribution; deletion across DB, object store, queues, indexes, caches and provider-managed data.

**Release gate:** repeatable capacity model, regional recovery, verified deletion and cost-per-query/ingestion reporting.

## Phase 4 — Large-scale operation

Multi-region API/worker fleets with controlled write locality; shard only where measured volume/tenant skew requires it; dedicated retrieval/index capacity with tenant filters; load/chaos/restore/DR exercises; on-call and incident runbooks; publish capacity claims only with dated benchmarks and reproducible profiles.

**Release gate:** approved SLOs, peak-load and recovery tests, independent security review and data-protection assessment.
