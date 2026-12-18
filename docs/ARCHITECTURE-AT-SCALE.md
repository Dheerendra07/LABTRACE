# LABTRACE — Target architecture for 10M registered users

**Status:** target design, not a claim about the current deployment. See [SCALING-ROADMAP.md](./SCALING-ROADMAP.md) for verified implementation status and release gates.

## 1. System boundary

LABTRACE is a research-memory system: immutable source versions, page-aware chunks, experiments, research entities, findings and evidence links. It can retrieve evidence and ask an AI model to draft an answer; it does not certify scientific truth.

Separate three planes:

- **Control plane:** identity, workspace membership, roles, quotas, billing, provider configuration and audit policy.
- **Data plane:** source ingestion, document processing, retrieval, answer generation and research records.
- **Evidence plane:** canonical source versions, checksums, page/chunk locations, citation IDs and verification rules.

PostgreSQL and private object storage are the source of truth. Moss and future search/model providers are replaceable adapters.

## 2. Workload assumptions

“10 million users” means registered accounts, not ten million simultaneous requests. A planning envelope:

| Assumption | Value |
|---|---:|
| Registered accounts | 10,000,000 |
| Daily active accounts | 5% = 500,000 |
| API calls per active account/day | 20 |
| Average API traffic | ~116 requests/second |
| Busy-hour planning multiplier | 10× |
| Inference queries per active account/day | 0.5 |
| Inference volume | ~250,000 queries/day |

These are engineering assumptions, not observed LABTRACE metrics or a capacity guarantee. Load tests must replace them before production sizing. PDF ingestion and inference need separate capacity budgets from metadata API traffic.

## 3. Target topology

```mermaid
flowchart TB
  U[Researchers / Teams] --> EDGE[CDN + WAF + API Gateway]
  EDGE --> WEB[Static Console]
  EDGE --> API[Stateless API Fleet]
  API --> AUTH[Identity + Workspace Control Plane]
  API --> META[(PostgreSQL Metadata)]
  API --> CACHE[(Redis Cluster)]
  API --> OUTBOX[(Transactional Outbox)]
  OUTBOX --> BUS[Durable Queue / Event Bus]
  BUS --> WORKERS[Ingestion Worker Pool]
  WORKERS --> SCAN[File Validation + Malware Scan]
  SCAN --> STORE[(Private Object Storage)]
  SCAN --> EXTRACT[PDF / Office Extraction + OCR]
  EXTRACT --> CHUNK[Normalize + Chunk + Provenance]
  CHUNK --> INDEX[Embedding / Index Adapter]
  INDEX --> VECTOR[(Vector + Lexical Search)]
  API --> RETRIEVE[Retrieval Orchestrator]
  RETRIEVE --> META
  RETRIEVE --> VECTOR
  RETRIEVE --> RERANK[Rank Fusion + Reranking]
  RERANK --> MODEL[Model Gateway]
  MODEL --> VERIFY[Citation + Evidence Validation]
  VERIFY --> API
  API --> OBS[OpenTelemetry / Logs / Metrics]
  WORKERS --> OBS
  RETRIEVE --> OBS
```

Start with a **modular monolith**, not a premature fleet of microservices. Split ingestion, retrieval or model gateway only when their load, security or release profile requires independent scaling.

## 4. Identity and workspace isolation

The authenticated session resolves a server-side principal and active workspace. Never trust a tenant ID submitted by the browser.

For each operation: resolve user + active workspace from the principal; check role and resource permission; pass `workspace_id` through service and repository boundaries; include it in every query/join/update/delete and retriever filter; re-check authorization before returning a PDF or evidence excerpt.

Target controls:
- Mandatory `workspace_id` on all tenant-owned rows.
- Composite foreign keys such as `(workspace_id, document_id)`.
- Composite indexes beginning with `workspace_id`.
- PostgreSQL RLS as defence in depth, not a replacement for application authorization.
- Cross-workspace tests for every endpoint, including download and search.
- Separate platform administration from workspace roles.

Tenant isolation is a release gate, not a later performance optimization.

## 5. Durable ingestion pipeline

```mermaid
sequenceDiagram
  participant R as Researcher
  participant A as API
  participant D as PostgreSQL
  participant O as Private Object Store
  participant Q as Queue
  participant W as Worker
  participant I as Search Index
  R->>A: Request upload session
  A->>D: Pending source + idempotency record
  A-->>R: Short-lived signed upload URL
  R->>O: Upload directly to private storage
  O-->>Q: Object-created event
  Q->>W: Process source
  W->>D: Claim job + verify workspace
  W->>W: Scan, extract, normalize, chunk
  W->>I: Upsert immutable-version chunks
  W->>D: Persist checksum + manifest + status
  W-->>Q: Acknowledge idempotently
```

Use private encrypted object storage with versioning; signed short-lived URLs; MIME/file-signature/size/page/decompression validation; isolated malware scanning and extraction; transactional outbox; idempotent workers; retries with jitter and dead-letter queues. A replacement paper creates a new source version/checksum. OCR is a separately metered path.

## 6. Retrieval and answer pipeline

Authorize the workspace before retrieval; apply tenant filters inside each retriever; run lexical and vector retrieval in parallel; merge with reciprocal-rank fusion; re-fetch canonical records and verify chunk/version IDs and hashes; build a bounded evidence pack; call the model through a provider adapter with timeouts/token budgets; validate every citation label; persist the answer trace; abstain or return explicit degraded retrieval when dependencies fail.

Citation membership proves provenance, not semantic entailment. Answer correctness needs a separately judged evaluation set.

## 7. Storage and indexing choices

| Concern | Early scale | Larger scale |
|---|---|---|
| Canonical metadata | PostgreSQL | HA PostgreSQL, replicas, pooling, measured partitioning |
| Full-text | PostgreSQL FTS | Dedicated search cluster if justified |
| Vector | pgvector | Partitioned/sharded vector service after benchmark |
| Originals | Private object storage | Replication, lifecycle and retention controls |
| Sessions/cache | Redis | Redis cluster with explicit eviction policy |
| Jobs | Durable queue | Queue/event bus partitioned by workload or tenant |

Do not shard PostgreSQL or add Kafka because the number 10M appears in a brief. First measure connections, query plans, table/index size, write amplification and tenant skew.

### Database discipline

Use a bounded pool per process and a connection pooler such as PgBouncer between a large API fleet and PostgreSQL. Budget connections across API replicas, workers, migration jobs and admin tools. Set connection/statement timeouts. Keep extraction and model calls outside transactions. Use short transactions, keyset pagination and bounded responses. Partition append-only tables only when measurements show need. Use expand → deploy → backfill → contract migrations.

## 8. Reliability, security and cost

**Reliability:** timeouts; bounded retries with exponential backoff/jitter; circuit breakers; bulkheads; queue backpressure; graceful shutdown; readiness checks; point-in-time recovery and tested restores.

**Security:** OIDC/passkeys or reviewed identity provider; MFA for privileged users; secure session rotation; workspace authorization; CSRF; encryption in transit/at rest; secrets manager; signed URLs; malware scanning; retention/deletion controls; immutable audit export.

**Cost:** per-workspace storage/inference budgets; token/concurrency caps; tenant-safe caches; separate metadata traffic from extraction and paid inference; track cost per successful ingestion and answered query.

## 9. Observability and proposed SLOs

Use shared request IDs and OpenTelemetry traces across API, queue, workers, retrieval and model calls. Logs must not contain raw source text, passwords, cookies, authorization headers or provider secrets.

Proposed targets (not current achievements):

| Signal | Initial target |
|---|---:|
| Authenticated metadata API availability | 99.9% monthly |
| Metadata API latency | p95 below 300 ms, excluding upload/inference |
| Accepted ingestion jobs | 99% complete or reach visible terminal failure within agreed window |
| Citation integrity | 100% of returned IDs resolve to authorized records |
| Cross-workspace isolation suite | 100% pass before release |

Monitor request/error rate, p50/p95/p99 latency, queue depth/age, retries, indexing lag, DB pool wait, slow queries, provider latency/errors, token cost, upload rejection and tenant quotas.

## 10. Deployment maturity

**Preview/MVP:** one region, one API, PostgreSQL/pgvector, Moss adapter; no multi-region or large-scale claims.

**Team growth:** multiple stateless API instances, HA PostgreSQL + pooler, Redis-backed shared limits, durable queue, separate workers, CDN/WAF, private object storage and tested backups.

**Large scale:** regional API/worker fleets, workspace home-region writes, replicas, measured partitioning, dedicated search/vector capacity, object replication, DR and SLO-driven autoscaling.

## 11. Current limits

The current repository is still an MVP. It now contains an initial private S3-compatible object-storage adapter with workspace-scoped keys, server-side Signature V4 requests and checksum verification on download. The Render preview still needs a real private bucket and credentials before PDF uploads are enabled; provider backups, lifecycle rules and restore tests are not yet configured. Shared distributed rate limits, durable async ingestion, multi-region failover, OIDC/MFA, production SLO evidence and a completed 10M-user load test are also outstanding. See [SCALING-ROADMAP.md](./SCALING-ROADMAP.md) before making capacity claims.
