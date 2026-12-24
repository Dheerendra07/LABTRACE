# Running with Docker

Needs Docker with Compose.

1. Copy `.env.example` to `.env` and set `POSTGRES_PASSWORD` to a long random value. Everything else is optional.
2. Start it:

```bash
docker compose up --build -d
```

3. Open <http://localhost:4000> and create an account.

Migrations run when the app starts. All data, including original files, is in the `labtrace_db` volume. A volume is not a backup:

```bash
docker compose exec db pg_dump -U labtrace labtrace > labtrace-backup.sql
```

Stop with `docker compose down`. Adding `-v` also **deletes all data**.

Behind a reverse proxy, set `TRUST_PROXY_HOPS` to the exact number of proxies. Too high lets clients fake their address and dodge rate limits.
