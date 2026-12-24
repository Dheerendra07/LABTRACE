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
| `POST /workspaces`, `POST /workspaces/:id/open`, `PATCH /workspace` | Create, switch, rename |
| `GET /members`, `PATCH /members/:id/role`, `DELETE /members/:id` | People |
| `GET`, `POST /invitations`, `POST /invitations/:id/revoke` | Links last 72 hours and work once |
| `POST /invitations/preview`, `/accept`, `/join` | New account, or existing account with the invited email |
| `POST /bootstrap` | Operator only: claims the default workspace with `LABTRACE_ADMIN_TOKEN` while no accounts exist |

## Research: `/research`

| Method and path | Purpose |
|---|---|
| `GET /status` | Public. Which services are configured. |
| `GET /overview` | Counts, items needing attention, recent activity |
| `GET /search?q=` | Search as you type |
| `POST /ask` | `{ question, topK? }`. JSON for quoted answers; Server-Sent Events (`meta`, `delta`, `complete`, `error`) for AI ones. |
| `GET /answers`, `GET`, `DELETE /answers/:id` | Reading one re-checks its receipt and sources |
| `GET /documents`, `GET`, `PATCH`, `DELETE /documents/:id` | `?version=` reads an older version |
| `POST /documents/pdf` | Multipart `file`; `documentId` adds a version |
| `POST /documents/text` | `{ title, content, documentType?, documentId? }` |
| `GET /originals/:versionId` | The exact file that was uploaded |
| `GET`, `POST /experiments`, `GET`, `PATCH`, `DELETE /experiments/:id` | `parentExperimentId` marks a repeat |
| `POST /experiments/preflight` | `{ title, hypothesis }`. Earlier similar attempts and a verdict. |
| `GET`, `POST /findings`, `GET`, `DELETE /findings/:id` | Evidence is `[{ sourceId, role }]`, a passage or experiment |
| `POST /findings/:id/review`, `POST /findings/:id/evidence`, `DELETE /findings/:id/evidence/:sourceId` | |
| `GET /conflicts`, `POST /conflicts/dismiss` | |
| `GET /graph`, `POST /entities`, `DELETE /entities/:id`, `POST /relationships` | The map |
| `GET /activity`, `GET /activity/verify`, `GET /export` | |

PDFs: up to 15 MB and 200 pages, with selectable text. Scans are not supported.

`GET /health` reports that the process is up; `GET /health/ready` that the database is reachable.

## Changed in 1.0

`/research/query`, `/query/stream`, `/index`, `/index/pdf` and the raw `POST /documents` were removed. `/ask` replaces the first two. The others wrote unverified text into a search index shared by everyone.
