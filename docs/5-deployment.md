# Deployment

CI builds the images and pushes them to `ghcr.io/goliathlabs/applica-backend`
and `ghcr.io/goliathlabs/applica-frontend`. The server only pulls them.

| Tag | Built from | Use |
| --- | --- | --- |
| `1.2.3`, `1.2`, `1` | the [release](https://github.com/GoliathLabs/applica/releases) `v1.2.3` | pin a version (recommended) |
| `latest` | the newest release | follow releases, not every commit |
| `master` | every push to `master` | the newest state, before it is released |
| short commit SHA, e.g. `9a5eaff` | every push to `master` and every release | pin an exact build |

A pre-release tag (`v1.2.0-rc1`) publishes its version tags but leaves
`latest` where it is.

`docker-compose.yml` runs frontend, backend and PostgreSQL behind an existing
Traefik reverse proxy (external network `proxy`).

⚠️ Set `TRUST_PROXY=true` on the backend. Behind Traefik every request
arrives from the proxy's address, so without it all members share one
rate-limit bucket and 60 requests a minute is reached quickly. With it, the
limits count per member again. Do not set it when the backend is reachable
directly - the header can then be made up (see
[Configuration](4-configuration.md#behind-a-reverse-proxy)). The LDAP directory is not
part of it - the backend connects to the club's existing server.

## Setup

1. Copy `.env.example` to `.env` next to `docker-compose.yml` and fill it in
   (see [Configuration](4-configuration.md)). At least set `JWT_SECRET`, the
   LDAP and SMTP settings, `PUBLIC_API_BASE_URL` and `FRONTEND_ORIGIN`.
2. Adjust the Traefik host rules in `docker-compose.yml` to your domains.
3. Start:

   ```bash
   docker compose pull
   docker compose up -d
   ```

The backend applies database migrations on startup.

## Updates and rollback

Set `IMAGE_TAG` in `.env` to the version to run - e.g. `1.2.3`, or `1` to
follow all 1.x releases - and apply it:

```bash
docker compose pull
docker compose up -d
```

To roll back, set `IMAGE_TAG` to the previous version and run the same two
commands. The About page of the app shows which version is running.
