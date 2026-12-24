# Architecture

One Node.js process, one PostgreSQL database, and a browser app with no build step. Moss is optional.

```
public/            Browser app (ES modules). js/core.js holds shared parts; js/fields.js the wording
                   for each kind of research; js/scenes.js the drawings; one file per screen.
                   sw.js keeps the app itself, never research, on the device.
src/routes/        HTTP: validates input, applies roles, calls repositories.
src/db/            All SQL. Every function takes the workspace it may touch.
src/research/      Pure logic: citations, grounding, drift, similarity, rank fusion,
                   reference formats, reports.
src/services/      PDF reading, retrieval, the paper registry and its weekly check, the example project,
                   the offline app shell, clean-up, the Moss adapter.
database/migrations/
```

## How a question is answered

1. The question becomes search terms. Any shared term makes a record a candidate; candidates are scored by how much of the question's *distinctive* wording they cover. Weak matches are dropped, so unrelated questions return nothing.
2. If Moss is configured, its semantic results are merged by rank. Moss returns ids only: text is always re-read from this workspace's own rows.
3. Only the current version of each source is searched. Older versions stay readable and citable.
4. Without Moss, the best sentences are quoted directly. With it, the answer is streamed, then each sentence is checked against the passage it cites.
5. The answer is saved with a SHA-256 receipt over the question, the answer and each source's text. The receipt is also written into the activity log.

## Evidence drift

A finding links to exact passages in an exact version. When a newer version exists, `research/drift.ts` looks for each cited sentence anywhere in its text. All present means no alarm; otherwise the finding needs a review until someone records one. An experiment edited after being linked is compared with how it was when linked, so saving it unchanged or changing its tags raises nothing, and a real change is shown before and after. Deleting cited evidence marks the finding too.

## Watching papers

`services/registry.ts` looks a DOI up at Crossref, or DataCite for preprints and datasets. `services/paper-watch.ts` runs shortly after start and every 30 minutes, claiming papers not checked for a week. Claims are locked in the database, so two instances don't check the same paper, and a server that sleeps catches up when it wakes. If the registry is unreachable, papers are released and tried again.

- Retractions and expressions of concern flag the paper and every finding linked to it before the notice. Corrections and new preprint versions show on the paper only.
- A retracted paper stops counting for or against a finding.
- A finding stays `unsettled` in search and answers until someone reviews it.
- A PDF's DOI is only accepted if the registered title appears in the PDF, because papers cite other papers' DOIs. One typed by hand that doesn't match has to be confirmed.

## Saving safely

Phones lose signal and colleagues edit the same record, so writes are built for both.

- **Exactly once:** the browser picks a new record's id. If the reply is lost it sends the same request again, and the server recognises the id. Reads and these creates are retried automatically; nothing else is.
- **No silent overwrites:** experiments and findings carry a `revision` that rises with each change. A save says which revision it was based on, and is refused if that is no longer the latest. The form stays open, names who saved, and lets the person decide.
- **Honest reviews:** a review counts from when the finding was *read*, not when it was saved, so a retraction that lands in between is not marked as seen.

## Backup and restore

`db/backup-repository.ts` holds one list of tables and columns. Export reads it and restore writes it, so the two can't drift apart.

- An export is one consistent picture of the workspace, streamed, with original files read one at a time.
- A restore always makes a new workspace, in a single transaction. Every record gets a new id, so a file can never reach another workspace's data and can be restored twice.
- The file is not trusted: hashes and receipts are worked out again, values pass the same database checks as anything else, and originals must match their recorded fingerprint. Only the person restoring can be credited by name.

## Opening without a server

`GET /console/sw.js` is a service worker with a version made from the app's own files. It stores that set of files as a whole, only if every one carries the same version, and deletes older sets. The app then opens at once while a sleeping server wakes, and waits for it. Research always comes from the server.

## Tamper-evident log

A database trigger gives each `audit_events` row a sequence number, the previous row's hash and its own. `GET /research/activity/verify` recomputes the chain. Someone with full database access could rebuild the entire chain, which is why the app shows the latest fingerprint for people to keep elsewhere.

## Rules and where they live

- **Workspaces are separate:** the session decides the workspace, never the request. Repositories filter by it, and composite foreign keys stop links across workspaces.
- **Originals survive deploys:** files are stored in PostgreSQL, because container disks are wiped.
- **The schema is always current:** the server applies migrations under a lock before it listens.
- **Limits are shared:** per-person and sign-in limits are counted in PostgreSQL, so they survive restarts and hold across instances. If counting fails, requests are let through. `services/upkeep.ts` clears old counters and expired sessions every six hours.
- **Stored text is what was hashed:** characters PostgreSQL cannot keep are removed before hashing.

## Known limits

Retraction checks are only as good as the registries: papers without a DOI are not watched, and some publishers report late. PDFs are parsed in the web process, two at a time. Similarity and conflict checks compare shared wording, so they can miss a match phrased in completely different words.
