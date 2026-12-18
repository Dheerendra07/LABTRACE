# LABTRACE security posture

## Current prototype boundary

The current API has first-owner bootstrap, password-based accounts, revocable server-side sessions, role checks and manual-link collaborator invitations within one default workspace. Research write routes record the authenticated actor in audit events and in `created_by` where the schema supports it. It is still a prototype and is not ready for public multi-user deployment.

Do not deploy it publicly until the remaining controls below are implemented and independently reviewed.

## Controls already present

- Secrets are read from server environment variables; no Moss credentials belong in browser code or Git.
- A one-time bootstrap token creates the first owner; it is not used for normal research requests.
- Passwords are stored using scrypt with a random per-password salt and fixed verification parameters.
- Session IDs are random, stored only as SHA-256 hashes server-side, expire after seven days and are revocable.
- Session cookies are HttpOnly and SameSite=Strict; mutating browser requests require a CSRF cookie/header match and same-origin validation.
- Research writes require owner/admin/researcher roles; viewer role is read-only.
- The legacy bearer-token fallback defaults off and is available only in non-production when explicitly enabled.
- API requests have a process-local rate limit; inference and PDF uploads have stricter limits.
- Research writes persist the authenticated actor UUID in audit events; document, experiment and finding rows also retain `created_by` where available.
- PDF uploads enforce a 15 MB, 200-page and 500-chunk cap and check the PDF magic header.
- Original PDFs use workspace-scoped object keys and a private S3-compatible storage adapter with AWS Signature V4 requests; no public object URLs are exposed. Local filesystem fallback is development/test only.
- RAG passages are matched against registered PostgreSQL chunk IDs and SHA-256 content checksums before answer generation.
- Citation labels are restricted to the retrieved evidence set.
- Security-sensitive package audit is part of CI.

## Deployment configuration

- Set `LABTRACE_ADMIN_TOKEN` to a unique random first-owner bootstrap secret with at least 32 characters. Remove/rotate it after owner creation; never enable the legacy fallback in production.
- Keep `LABTRACE_ALLOW_BOOTSTRAP_TOKEN=false` in production.
- Set `MOSS_PROJECT_ID` and `MOSS_PROJECT_KEY` only in server-side secrets.
- Set `POSTGRES_PASSWORD` independently from the API token.
- Set `TRUST_PROXY_HOPS` to the exact number of trusted reverse proxies in front of the Node process. Keep it at `0` for direct local access. Do not guess this value.
- Do not mount the API or PostgreSQL directly to a public network without a reviewed network policy.

## Limitations that block production release

1. The system is still limited to one default workspace. Collaborator invitations are created as manually shared, single-use links; email ownership is not verified. Account recovery, MFA, workspace administration UI and general multi-workspace provisioning are not implemented.
2. Rate limiting uses an in-memory store and is not shared between multiple server instances.
3. The private object-storage adapter is implemented but still requires a private bucket and least-privilege credentials. The current Render preview does not have those credentials configured, so production PDF uploads are rejected rather than stored on ephemeral container disk. Configure storage, lifecycle/retention, versioning and backups before enabling research uploads.
4. There is no malware scanning or OCR pipeline for uploaded files.
5. There is no semantic entailment verifier. Citation membership and source checksums establish provenance, not that every generated claim is logically supported.
6. Audit events are stored in PostgreSQL and now identify the actor for research write routes, but they do not yet have a retention/export policy, immutable archival or tamper-evident external sink.
7. No production penetration test or privacy review has been completed.

## Incident and data handling

Do not put confidential, personal, regulated or unpublished research into a public/demo instance. Use material that the workspace owner is authorized to process. Synthetic demo records must remain labelled synthetic.
