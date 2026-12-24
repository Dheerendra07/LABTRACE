# API (v1)

Base path `/api/v1`. JSON unless noted. Errors look like `{ "error": { "code", "message" } }`.

Sign-in sets an HttpOnly `labtrace_session` cookie and a readable `labtrace_csrf` cookie. Every request other than GET must send that value in `X-Labtrace-CSRF`. The session decides which workspace is used. Viewers can read and ask; other changes need researcher, admin or owner.

## Accounts: `/auth`

| Method and path | Purpose |
|---|---|
| `GET /status` | Is sign-up open? |
| `POST /signup` | `{ email, displayName, password }`. Returns the recovery code once. |
| `POST /login`, `POST /logout` | |
| `POST /recover` | `{ email, recoveryCode, newPassword }`. Signs out every device and issues a new code. |
| `GET /me`, `PATCH /me` | Profile and workspaces |
| `POST /password`, `POST /recovery-code`, `POST /account/delete` | Need `currentPassword` |
| `GET /sessions`, `DELETE /sessions/:id` | Signed-in devices |
| `POST /workspaces`, `POST /workspaces/:id/open`, `PATCH /workspace` | Create, switch; `PATCH` takes `{ name?, field? }` (owner) |
| `POST /workspaces/example` | Opens a small invented project, making it on first use |
| `POST /workspaces/restore` | Multipart `file`: an export without its `files` list, up to 50 MB. Makes a new workspace and returns `originals`, from old version ids to new ones. |
| `POST /workspace/delete` | `{ currentPassword }` (owner). Erases the open workspace. The example needs no password. |
| `GET /members`, `PATCH /members/:id/role`, `DELETE /members/:id` | People |
| `POST /members/:id/make-owner` | `{ currentPassword }` (owner). Hands the workspace over; the previous owner becomes an admin. |
| `GET`, `POST /invitations`, `POST /invitations/:id/revoke` | Links last 72 hours and work once |
| `POST /invitations/preview`, `/accept`, `/join` | New account, or existing account with the invited email |
| `POST /bootstrap` | Operator only: claims the default workspace with `LABTRACE_ADMIN_TOKEN` while no accounts exist |

## Reference check: `/check`

| Method and path | Purpose |
|---|---|
| `POST /check` | No account. JSON `{ references }` or multipart `file` (PDF, .docx, BibTeX, RIS, text; up to 25 MB). Only from the site itself. 40 an hour per network. |
| `POST /check/member` | The same, signed in: 60 an hour, and more searches per check. |

Up to 1,500 references. The answer is a stream of Server-Sent Events: `meta` `{ total, found, own, recognised, list }`, then `items` and `progress` as results arrive, then `complete` `{ counts, checkedAt }` or `error`. Each item has a `verdict`:

| Verdict | Meaning |
|---|---|
| `retracted`, `concern`, `corrected` | A notice is on record; see `notices` |
| `clear` | Looked up, nothing on record that day |
| `compared` | No DOI; its title is not on the Retraction Watch list |
| `unknown` | The DOI isn't registered |
| `unmatched` | No DOI, and no paper that fits for certain |
| `unsearched` | Beyond this check's limit of searches; send it again |
| `unavailable` | The registry didn't answer |

`matchedBy` is `doi` or `title`. Send `409`/`429`/`503` answers again later.

## Own papers: `/publications`

Personal to the signed-in account, not to a workspace.

| Method and path | Purpose |
|---|---|
| `GET /` | Your papers, with notices |
| `POST /orcid` | `{ orcid }`. Reads the public works on that record. |
| `POST /` | `{ references }`: BibTeX, RIS or DOIs |
| `PATCH /:id` | `{ reason }`: your own words for the declaration |
| `DELETE /:id`, `DELETE /` | Remove one; remove all and disconnect ORCID |
| `POST /seen` | Marks new notices as seen |
| `GET /declaration?today=YYYY-MM-DD` | A draft covering the last five years |

## Research: `/research`

| Method and path | Purpose |
|---|---|
| `GET /status` | Public. Which services are configured. |
| `GET /overview` | Counts, items needing attention, `unfinished` records, recent activity |
| `GET /search?q=` | Search as you type |
| `POST /ask` | `{ question, topK? }`. JSON for quoted answers; Server-Sent Events (`meta`, `delta`, `complete`, `error`) for AI ones. |
| `GET /answers`, `GET`, `DELETE /answers/:id` | Reading one re-checks its receipt and sources |
| `GET /documents`, `GET`, `DELETE /documents/:id` | `?version=` reads an older version. `flag` is `retracted`, `concern`, `corrected` or null. |
| `POST /documents/pdf` | Multipart `file`; `documentId` adds a version |
| `POST /documents/text` | `{ title, content, documentType?, documentId? }` |
| `POST /documents/doi` | `{ doi }`. Adds a paper from Crossref or DataCite. |
| `POST /documents/import` | `{ references }`: BibTeX, RIS or DOIs, up to 500 (120 bare DOIs). Returns `{ added, skipped, unreadable }`. |
| `PATCH /documents/:id` | `{ title?, doi?, confirmed? }`. `409 DOI_MISMATCH` if the DOI's title isn't in the source; resend with `confirmed: true`. |
| `POST /documents/:id/acknowledge` | Keeps a flagged paper and takes it off Home |
| `POST /documents/resting-on` | Which of your findings rest on a paper |
| `GET /bibliography?format=bib\|ris&finding=` | References as a file, for everything or one finding |
| `GET /originals/:versionId` | The exact file that was uploaded |
| `POST /originals/:versionId` | Multipart `file`. Puts an original back after a restore; only the exact same file is accepted. |
| `GET`, `POST /experiments`, `GET`, `PATCH`, `DELETE /experiments/:id` | `parentExperimentId` marks a repeat; one record includes its `revisions`. `POST` accepts an `id`, `PATCH` a `revision`. |
| `POST /experiments/preflight` | `{ title, hypothesis }`. Earlier similar attempts and a verdict. |
| `GET`, `POST /findings`, `GET`, `DELETE /findings/:id` | Evidence is `[{ sourceId, role }]`, a passage or experiment. `POST` accepts an `id`. |
| `GET /findings/:id/report` | The finding, its evidence and references as Markdown |
| `POST /findings/:id/review` | `{ statement, status, reason?, revision?, readAt? }` |
| `POST /findings/:id/evidence`, `DELETE /findings/:id/evidence/:sourceId` | |
| `GET /conflicts`, `POST /conflicts/dismiss` | |
| `GET /graph`, `POST /entities`, `DELETE /entities/:id`, `POST /relationships` | The map |
| `GET /activity`, `GET /activity/verify` | |
| `GET /export` | A full backup as JSON, with original files in `files` as base64 |

PDFs: up to 15 MB and 200 pages, with selectable text. Scans are not supported.

`GET /health` reports that the process is up; `GET /health/ready` that the database is reachable.

## Saving safely

- **Repeating a create:** send your own UUID as `id` when creating an experiment or finding. Sending the same one again returns the first record instead of making a second, so a lost reply is safe to retry.
- **Two people editing:** send back the `revision` you read. If someone saved in between, nothing is written and you get `409 EDIT_CONFLICT` with `details: { revision, by, at }`.
- **Reviews:** send the `readAt` that came with the finding. Evidence that changed after that moment still asks for a review.
- `503 TRY_AGAIN` means two saves collided in the database. Nothing was written; send it again.

## Changed in 1.2

The export is now `labtrace-export-v2`: one list per kind of record, plus original files. Exports from 1.1 can be read but not restored.

Added: `id`, `revision` and `readAt` as above, restoring an export, the example workspace, workspace deletion, handing over ownership, and `unfinished` in the overview. `GET /experiments` returns up to 5,000 short records with the first 200 characters of `learnings`; open one for the rest. `GET /findings` also returns up to 5,000. An empty `PATCH` to an experiment is now `400`.

## Changed in 1.1

Added: DOI lookup, reference import and export, reports, acknowledgement and workspace `field`. Adding a paper whose DOI is already in the workspace returns `409 DUPLICATE_SOURCE`. Overview `attention.drifted[]` has a `reason` (`retracted`, `concern`, `lost`, `changed`), and there are new `unsupported` and `papers` lists. Evidence and search results may carry a `flag`; a finding's is `unsettled` until someone reviews it.

## Changed in 1.0

`/research/query`, `/query/stream`, `/index`, `/index/pdf` and the raw `POST /documents` were removed. `/ask` replaces the first two. The others wrote unverified text into a search index shared by everyone.
