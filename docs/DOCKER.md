# Local Docker run

## Prerequisites
- Docker Engine and Docker Compose
- Moss project credentials from the Moss dashboard

## Configure secrets
Copy `.env.example` to `.env` and fill in:
- `MOSS_PROJECT_ID`
- `MOSS_PROJECT_KEY`
- `LABTRACE_ADMIN_TOKEN` — one-time first-owner bootstrap secret (minimum 32 characters)
- `POSTGRES_PASSWORD` — use a separate strong random database password
- `DATABASE_URL` is set by Docker Compose to the internal PostgreSQL service

Do not commit the real `.env`. Do not paste these values into issues, chat or frontend code.

## Reverse proxy
For direct local Docker access leave `TRUST_PROXY_HOPS=0`. When placing the API behind a trusted reverse proxy, set it to the exact number of trusted proxy hops. Incorrect values can make client IP rate limiting unreliable or trust spoofable forwarding headers.

## Start
```bash
docker compose up --build -d
docker compose ps
```

Open the researcher console at http://localhost:4000/console/. On first run, use the one-time bootstrap secret to create the owner account; subsequent visits use the email/password account session. The API liveness endpoint is http://localhost:4000/health and readiness is http://localhost:4000/health/ready.

## Stop
```bash
docker compose down
```

The named `labtrace_db` volume preserves PostgreSQL research metadata and the named `labtrace_uploads` volume preserves uploaded originals across container recreation. Removing the volume deletes those local originals:
```bash
docker compose down -v
```

## Database
Docker Compose starts PostgreSQL with the pgvector extension. The container applies ordered SQL migrations before starting the API. The default workspace is created by migration. The current prototype uses one default workspace. The first owner is bootstrapped with `LABTRACE_ADMIN_TOKEN`; normal access uses password login, HttpOnly session cookies, CSRF checks and workspace roles. Invitations, MFA and workspace-administration screens remain future work.
- The bootstrap bearer token is intended for a single-user/local prototype. Do not expose this setup to the public internet or multi-user research teams.
- Local volume storage is not a backup or encrypted object-storage service.
- For a public deployment, add proper user authentication, workspace-level authorization, encrypted persistent object storage, backups, secrets management, request quotas and a security review first.
