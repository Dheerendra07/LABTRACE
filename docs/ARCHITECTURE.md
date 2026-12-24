# Architecture

One Node.js process, one PostgreSQL database, and a browser app with no build step. Moss is optional.

```
public/            Browser app (ES modules). js/core.js holds shared parts; one file per screen.
src/routes/        HTTP: validates input, applies roles, calls repositories.
src/db/            All SQL. Every function takes the workspace it may touch.
src/research/      Pure logic: citations, grounding, drift, similarity, rank fusion.
src/services/      PDF reading, retrieval, the Moss adapter.
database/migrations/
```

## How a question is answered

1. The question becomes search terms. Any shared term makes a record a candidate; candidates are scored by how much of the question's *distinctive* wording they cover. Weak matches are dropped, so unrelated questions return nothing.
2. If Moss is configured, its semantic results are merged by rank. Moss returns ids only: text is always re-read from this workspace's own rows.
3. Only the current version of each source is searched. Older versions stay readable and citable.
4. Without Moss, the best sentences are quoted directly. With it, the answer is streamed, then each sentence is checked against the passage it cites.
5. The answer is saved with a SHA-256 receipt over the question, the answer and each source's text. The receipt is also written into the activity log.

## Evidence drift

A finding links to exact passages in an exact version. When a newer version exists, `research/drift.ts` looks for each cited sentence anywhere in its text. All present means no alarm; otherwise the finding needs a review until someone records one. Experiments edited after being linked are treated the same way.

## Tamper-evident log

A database trigger gives each `audit_events` row a sequence number, the previous row's hash and its own. `GET /research/activity/verify` recomputes the chain. Someone with full database access could rebuild the entire chain, which is why the app shows the latest fingerprint for people to keep elsewhere.

## Rules and where they live

- **Workspaces are separate:** the session decides the workspace, never the request. Repositories filter by it, and composite foreign keys stop links across workspaces.
- **Originals survive deploys:** files are stored in PostgreSQL, because container disks are wiped.
- **The schema is always current:** the server applies migrations under a lock before it listens.
- **Stored text is what was hashed:** characters PostgreSQL cannot keep are removed before hashing.

## Known limits

Rate limits live in memory, so running several instances needs a shared store. PDFs are parsed in the web process, two at a time. Similarity and conflict checks compare shared wording, so they can miss a match phrased in completely different words.
