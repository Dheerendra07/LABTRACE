# Local Docker run

## Prerequisites
- Docker Engine and Docker Compose
- Moss project credentials from the Moss dashboard

## Configure secrets
Copy `.env.example` to `.env` and fill in:
- `MOSS_PROJECT_ID`
- `MOSS_PROJECT_KEY`
- `LABTRACE_ADMIN_TOKEN` — use a long random value (minimum 32 characters)

Do not commit the real `.env`. Do not paste these values into issues, chat or frontend code.

## Start
```bash
docker compose up --build -d
docker compose ps
```

Open the researcher console at http://localhost:4000/console/ and the API health endpoint at http://localhost:4000/health.

## Stop
```bash
docker compose down
```

The named `labtrace_uploads` volume preserves the uploaded originals across container recreation. Removing the volume deletes those local originals:
```bash
docker compose down -v
```

## Important deployment limitations
- This compose file runs only the current API and researcher console. PostgreSQL and Redis are not wired into runtime services yet.
- The bootstrap bearer token is intended for a single-user/local prototype. Do not expose this setup to the public internet or multi-user research teams.
- Local volume storage is not a backup or encrypted object-storage service.
- For a public deployment, add proper user authentication, workspace-level authorization, encrypted persistent object storage, backups, secrets management, request quotas and a security review first.
