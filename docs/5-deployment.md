# Deployment

CI builds the images and pushes them to `ghcr.io/goliathlabs/applica-backend`
and `ghcr.io/goliathlabs/applica-frontend`. The server only pulls them.

| Tag | Built from | Use |
| --- | --- | --- |
| `1.2.3`, `1.2`, `1` | the [release](https://github.com/GoliathLabs/applica/releases) `v1.2.3` | pin a version (recommended) |
| `latest` | every push to `master` | always the newest state |
| short commit SHA, e.g. `9a5eaff` | every push to `master` and every release | pin an exact build |

`docker-compose.yml` runs frontend, backend and PostgreSQL behind an existing
Traefik reverse proxy (external network `proxy`). The LDAP directory is not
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
