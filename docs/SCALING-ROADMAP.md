# LABTRACE implementation roadmap and release gates

A green Render liveness check only proves that the Node process is responding. It does not prove authentication, database migrations, Moss inference or document ingestion work.

## Current observed baseline — 17 December 2026

- Node.js + TypeScript + Express API and a static researcher console exist.
- Research endpoints cover PDF index/upload, evidence query, source listing/download, experiments, graph entities/relationships and findings.
- The account layer contains first-owner bootstrap, password hashing, server-side sessions, CSRF validation, invitations and role checks.
- PostgreSQL schema/migration scripts and synthetic CI benchmarks exist.
- Render preview responds on `/health` and serves `/console/`.
- On 18 December, the reviewed Render Blueprint was applied; the existing preview service/database were adopted, startup migrations ran and PostgreSQL connectivity was verified.
- Preview environment audit showed only `NODE_ENV`, `TRUST_PROXY_HOPS` and `UPLOAD_DIR`. Research status reported PostgreSQL not configured/not connected and Moss not configured. Auth status failed its DB dependency check.
- The previous Render start-command override was removed by the reviewed Blueprint; Dockerfile startup now runs the migration command before starting the API.
- A Render Free PostgreSQL instance was created for preview and currently expires on 16 January 2027. It is temporary infrastructure, not durable production storage.

## Phase 0 — Honest, inspectable preview

- [x] Isolated Render preview service.
- [x] Fixed Moss native runtime mismatch by moving from Alpine/musl to Debian/glibc and installing optional native dependencies.
- [x] Public `/health` liveness verified.
- [x] Console route and module sections verified.
- [x] Correct Render start-command override and verify startup migrations.
- [x] Wire the existing PostgreSQL resource into this exact service and confirm database connectivity.
- [ ] Configure the bootstrap secret on this exact service and complete first-owner setup.
- [ ] Configure Moss project ID/key on this exact service and run the manual live smoke workflow.
- [x] Implement an S3-compatible private object-storage adapter, workspace-scoped keys, production fail-closed behaviour and checksum verification on download.
- [ ] Configure the real private bucket and least-privilege credentials in Render; verify upload/download survives redeploy and perform a restore test.
- [ ] Re-check auth, upload, retrieval, source download and persistence after deployment.

**Release gate:** DB connected, migrations recorded, first-owner bootstrap closed, authenticated console works, provider status explicit, uploads survive redeploy.

## Phase 1 — Product-quality MVP

Pass explicit workspace context through every service/repository method; add cross-workspace tests for all endpoints; complete object-storage rollout with encryption, provider retention/versioning and backups; idempotent ingestion jobs; malware scanning and controlled OCR; source retry/cancel/reprocess/archive/delete; account recovery and privileged MFA; audit export/retention/deletion; PostgreSQL + fake-provider end-to-end tests.

**Release gate:** tenant isolation, storage durability, restore test, auth/security review and evidence/citation tests pass.

## Phase 2 — Team scale

Move process-local rate limits to Redis; add transactional outbox + durable queue; separate API, extraction, indexing and inference workers; dead-letter handling/retry budgets/per-tenant concurrency; provider gateway with timeouts/budgets/retrieval-only fallback; OpenTelemetry and dashboards; HA PostgreSQL + pooler; keyset pagination; load-test metadata, ingestion and inference separately.

**Release gate:** measured throughput/latency, no tenant leakage, queue recovery, provider outage and DB failover rehearsals.

## Phase 3 — Growth architecture

Benchmark PostgreSQL FTS + pgvector against dedicated search/vector options; partition only when telemetry justifies it; read replicas; tenant home-region routing/object replication; workspace quotas and cost attribution; deletion across DB, object store, queues, indexes, caches and provider-managed data.

**Release gate:** repeatable capacity model, regional recovery, verified deletion and cost-per-query/ingestion reporting.

## Phase 4 — Large-scale operation

Multi-region API/worker fleets with controlled write locality; shard only where measured volume/tenant skew requires it; dedicated retrieval/index capacity with tenant filters; load/chaos/restore/DR exercises; on-call and incident runbooks; publish capacity claims only with dated benchmarks and reproducible profiles.

**Release gate:** approved SLOs, peak-load and recovery tests, independent security review and data-protection assessment.

## Current preview blockers

The preview is inspectable but not a usable research workspace until the exact Render service has a database URL and completed migrations. Its current Render variable names do not include `DATABASE_URL`, `LABTRACE_ADMIN_TOKEN`, `MOSS_PROJECT_ID` or `MOSS_PROJECT_KEY`. Enter secrets only in Render or an authorized secret manager—never in Git, logs or this chat.
