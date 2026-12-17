# LABTRACE security posture

## Current prototype boundary

The current API is designed for a single trusted operator on a private/local deployment. It uses one server-side bootstrap bearer token and one default workspace. It is not an internet-facing multi-user product.

Do not deploy it publicly until the remaining controls below are implemented and independently reviewed.

## Controls already present

- Secrets are read from server environment variables; no Moss credentials belong in browser code or Git.
- The console holds the bootstrap token in page memory only and does not persist it to browser storage.
- Protected API routes require a constant-time bearer-token comparison.
- API requests have a process-local rate limit; inference and PDF uploads have stricter limits.
- PDF uploads enforce a 15 MB, 200-page and 500-chunk cap and check the PDF magic header.
- Original uploaded PDFs are written with owner-only file permissions on the local filesystem.
- RAG passages are matched against registered PostgreSQL chunk IDs and SHA-256 content checksums before answer generation.
- Citation labels are restricted to the retrieved evidence set.
- Security-sensitive package audit is part of CI.

## Deployment configuration

- Set `LABTRACE_ADMIN_TOKEN` to a unique random secret with at least 32 characters.
- Set `MOSS_PROJECT_ID` and `MOSS_PROJECT_KEY` only in server-side secrets.
- Set `POSTGRES_PASSWORD` independently from the API token.
- Set `TRUST_PROXY_HOPS` to the exact number of trusted reverse proxies in front of the Node process. Keep it at `0` for direct local access. Do not guess this value.
- Do not mount the API or PostgreSQL directly to a public network without a reviewed network policy.

## Limitations that block production release

1. There is no end-user identity system, MFA, invitation flow, or workspace-level RBAC enforcement in the request path.
2. Rate limiting uses an in-memory store and is not shared between multiple server instances.
3. Original files are stored in a local Docker volume, not encrypted object storage with backup and retention controls.
4. There is no malware scanning or OCR pipeline for uploaded files.
5. There is no semantic entailment verifier. Citation membership and source checksums establish provenance, not that every generated claim is logically supported.
6. Audit events are stored in PostgreSQL but do not yet have a retention/export policy or tamper-evident external sink.
7. No production penetration test or privacy review has been completed.

## Incident and data handling

Do not put confidential, personal, regulated or unpublished research into a public/demo instance. Use material that the workspace owner is authorized to process. Synthetic demo records must remain labelled synthetic.
