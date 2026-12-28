# Deployment

CI builds the images and pushes them to `ghcr.io/starkstrom-infrastructure/applica-backend`
and `ghcr.io/starkstrom-infrastructure/applica-frontend`. The server only pulls them.

| Tag | Built from | Use |
| --- | --- | --- |
| `1.2.3`, `1.2`, `1` | the [release](https://github.com/StarkStrom-Infrastructure/applica/releases) `v1.2.3` | pin a version (recommended) |
| `latest` | the newest release | follow releases, not every commit |
| `master` | every push to `master` | the newest state, before it is released |
| `1.2.3-r1` | a rebuild of that release for security updates of the base image | pin an exact rebuild |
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

A variable in `.env` only reaches the containers if `docker-compose.yml`
names it in the service's `environment`. The shipped file names every
variable from [Configuration](4-configuration.md) and a test keeps it that
way; a local copy or override of the compose file has to do the same.
Check what the backend actually got with
`docker compose exec backend printenv TRUST_PROXY`.

## Setup

1. Copy `.env.example` to `.env` next to `docker-compose.yml` and fill it in
   (see [Configuration](4-configuration.md)). At least set `POSTGRES_PASSWORD`,
   `JWT_SECRET`, `DATA_ENCRYPTION_KEY`, `ORG_NAME`, `PRIVACY_URL`, the LDAP and
   SMTP settings, `PUBLIC_API_BASE_URL` and `FRONTEND_ORIGIN`, and put your
   legal texts into `./legal-texts`
   ([The declarations](6-membership-application.md#the-declarations)); to try
   it out, `cp -r docs/examples/legal-texts ./legal-texts` - replace the
   sample wording before real use. Create the directory before the first
   start, otherwise Docker creates it empty and owned by root.
   Production refuses to start without the secrets, the name, the texts and the
   privacy link.
2. Set `APP_HOST` (portal) and `API_HOST` (API) for the Traefik host rules in `docker-compose.yml`; the defaults are placeholders.
   The labels expect an entry point `https` and a certificate resolver `http`
   in your Traefik; change them if yours are named differently.
3. Start (`docker network create proxy` first, if your Traefik has not
   already created that network):

   ```bash
   docker compose pull
   docker compose up -d
   ```

The backend applies database migrations on startup.

## Backup and keys

Applica keeps its state in PostgreSQL; accounts live in the LDAP directory,
which needs its own backup. Back up every night, outside the server:

```bash
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > applica.dump
```

The dump holds personal data: store it encrypted and limit its retention.
Keep `DATA_ENCRYPTION_KEY` (and `.env`, `legal-texts/`) somewhere else, for
example in a password vault. Without the key the IBANs, BICs and SEPA files in
a restored database cannot be read.

Restore into an empty database with the backend stopped, then check the member
count and open one application as the board:

```bash
docker compose stop frontend backend
docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner' < applica.dump
docker compose up -d
```

| Secret | Changing it |
| --- | --- |
| `JWT_SECRET` | Everybody is signed out. Do it at once if it may have leaked. |
| `DATA_ENCRYPTION_KEY` | **Not supported**: nothing re-encrypts stored data, so IBANs, BICs and SEPA files become unreadable. |
| `CAPTCHA_HMAC_KEY` | Captchas in flight become invalid. |
| `POSTGRES_PASSWORD` | Only read when the volume is created: change it in PostgreSQL (`\password`) as well as in `.env`. |
| LDAP, SMTP, OIDC, authentik, Slack, Turnstile | Change it there and in `.env`, then `docker compose up -d`. |

**Running on a data key published in this repository** (the development or
test value): the backend starts and logs an error. With no bank data stored
yet, set your own key now. Otherwise keep the key, as there is no way to
re-encrypt yet, restrict access to the database and its backups, and set
`CAPTCHA_HMAC_KEY` so that captchas do not depend on it.

## Health and monitoring

Both endpoints are public and return booleans and timestamps only; the reason of a failure is in the backend log.

| Endpoint | Meaning |
| --- | --- |
| `GET /api/health` | Liveness: the process answers. Touches neither database nor LDAP. The compose healthcheck uses it. |
| `GET /api/ready` | Readiness, cached for 5 seconds. Checks the database, that every migration of the journal is applied, an LDAP admin bind (2 seconds each), and the background jobs. |

`/api/ready` returns `{"status": "ok" | "degraded" | "down", "checks": {...}}`:

- `down` (HTTP 503): database unreachable or migrations behind. The backend cannot work.
- `degraded` (HTTP 200): LDAP does not answer, or the retention job has not succeeded within twice its interval (daily). The public application form still works; logins and member changes do not.
- `ok` (HTTP 200): everything fine. `checks.jobs` lists `lastRunAt`, `lastOkAt` and `lastError` of the retention job and, when authentik is configured, the welcome mail worker.

Suggested Uptime Kuma monitors:

1. HTTP(s) - Keyword on `/mitgliedsantrag` with a word of the form: the whole chain through the proxy and the frontend.
2. HTTP(s) - Json Query on `/api/ready`: expression `status`, expected value `ok` (alerts on `degraded` too), or `status != "down"` to alert only on outages.

On SIGTERM (`docker compose stop`, redeploy) the backend stops its jobs and accepting requests, lets running requests finish for up to 10 seconds, closes the database connections and exits 0.

## Updates and rollback

**Your own Traefik and CrowdSec names.** `docker-compose.yml` only expects an
entry point `https` and a certificate resolver `http`. Keep other entry points,
`tls` settings and middlewares in a `docker-compose.override.yml` (it overrides
label by label), otherwise an update of the compose file drops them. The
CrowdSec parser and scenarios are named `applica/*`: adjust profiles or
allowlists that use earlier names.

Set `IMAGE_TAG` in `.env` to the version to run - e.g. `1.2.3`, or `1` to
follow all 1.x releases - and apply it:

```bash
docker compose pull
docker compose up -d
```

To roll back, set `IMAGE_TAG` to the previous version and run the same two
commands. The About page of the app shows which version is running.

### Upgrading from PostgreSQL 17

Since 1.11.0 the compose file runs PostgreSQL 18 in a new volume
`postgres18_data` (the 18 image keeps its data below `/var/lib/postgresql`).
The old volume `postgres_data` is not touched, but a plain `up -d` starts with
an empty database. Move the data once, before the update:

```bash
docker compose stop frontend backend
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > applica-pg17.dump
docker compose pull && docker compose up -d postgres   # now 18, empty
docker compose exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner' < applica-pg17.dump
docker compose up -d
```

Check the member count in the app, then remove `postgres_data`
(`docker volume rm <project>_postgres_data`) once you no longer need the way back.
Rollback: set `IMAGE_TAG` to the previous version and the postgres image and
volume back to `postgres:17` / `postgres_data`.

## Logs

The backend writes JSON lines to stdout, one per request plus whatever goes
wrong. Two kinds of values are masked as `[redacted]` before a line is
written:

- **fields** that hold secrets or bank details (`iban`, `password`, `token`,
  `authorization`, ...), wherever they sit in the logged object
- **query parameters** with a secret in them, in every logged string - the
  request URL, error messages quoting a URL. The parameter name stays, so the
  line still shows that a token was there:
  `/api/membership-applications/confirm?token=[redacted]`

Query parameters are matched by name, case and `-`/`_` ignored: `code`,
`state`, `session_state`, `nonce`, `code_verifier`, `assertion`, `sig`,
`signature`, `otp`, `auth`, `authorization`, `cookie`, `jwt`, `iban`, `bic`,
and anything ending in `token`, `secret`, `password`, `passwd` or `key`. The
list is in `backend/src/common/redactUrl.ts`; a route that takes a secret
under another name has to add it there.

⚠️ This covers the backend's own log only. A reverse proxy in front of it
logs the full URL of each request, the confirmation token included - drop the
query string from its access log or keep that log short-lived.

## Courses of study

The member form and the application form offer the courses in the `courses`
table, grouped by university. A catalogue file fills it; Applica ships none by
default. `backend/data/study-programmes/augsburg.json` (Technische Hochschule
Augsburg and Universität Augsburg, winter semester 2026/27) is an example to copy:

```bash
docker compose exec backend bun run db:study-programmes data/study-programmes/augsburg.json          # dry run
docker compose exec backend bun run db:study-programmes data/study-programmes/augsburg.json --apply
```

Nothing is deleted: a course that isn't in the file any more stays on the
records that use it and is no longer offered. A stored course without a
university goes to the first university listing that name, so put your own one
first. A file of your own needs to be mounted into the container. Anything not
listed can be entered as free text.

## Cleaning up phone numbers

Older CSV imports stored phone numbers the member form refuses (`151 …`,
`0151/…`, `+49049 …`), and such a record can't be saved until the number is
fixed. A one-off command converts what is unambiguous to `+49…`; the rules
are in [Features](1-features.md#import-and-export). It isn't run on startup.

1. Dry run - writes nothing and prints only counts per field and pattern
   (how many would change, how many stay invalid), never a number or a name:

   ```bash
   docker compose exec backend bun run db:normalise-phones
   ```

2. Back up the database, then apply. All changes go into one transaction;
   if anything fails, nothing is written.

   ```bash
   docker compose exec postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > applica-before-phones.sql
   docker compose exec backend bun run db:normalise-phones --apply
   ```

Every changed member gets an audit entry (`MEMBER_UPDATED`, operator
`system:normalise-phones`, the changed field names only). Running it again
changes nothing more.

**LDAP**: a member update mirrors the mobile number (or, without one, the
landline) into the LDAP attribute `mobile`, so `--apply` does the same for
linked members whose mirrored number changed - but only where LDAP holds
that same number in the old spelling. A number set in LDAP directly is left
alone, and so is an empty one. `--skip-ldap` leaves LDAP out entirely. If the
LDAP sync fails, the database changes stay and the command exits with 3; a
rerun doesn't retry LDAP, the next edit of the member mirrors the number.

Exit codes: 0 done, 1 failed and rolled back, 2 wrong arguments, 3 database
done but the LDAP sync failed for some members.

Rollback: restore the dump (`psql` into an emptied database), or leave it -
the converted numbers are the same numbers in `+49…` form.

## CrowdSec

The backend writes its security events as JSON to stdout, each with the
client address, so CrowdSec can act on what happens inside the application -
not just on what the reverse proxy sees. A proxy log shows a 401; these lines
show that a password was wrong, which account was tried, and that a captcha
was rejected.

Ready-made configuration is in [`deploy/crowdsec/`](https://github.com/StarkStrom-Infrastructure/applica/tree/master/deploy/crowdsec):

```bash
cp deploy/crowdsec/parsers/s01-parse/applica.yaml /etc/crowdsec/parsers/s01-parse/
cp deploy/crowdsec/scenarios/applica.yaml         /etc/crowdsec/scenarios/
cp deploy/crowdsec/acquis.yaml                    /etc/crowdsec/acquis.d/applica.yaml
systemctl reload crowdsec
```

Adjust `container_name` in the acquisition to match the compose project.

### Events it reads

| `action` | Written when |
| --- | --- |
| `AUTH_FAILED` | a login was refused, with the account that was tried |
| `ACCESS_DENIED` | correct password, but not a field leader |
| `RATE_LIMITED` | a rate limit was hit, with the path |
| `CAPTCHA_FAILED` | the public application form was submitted without a valid captcha |

### Scenarios

| Scenario | Fires on |
| --- | --- |
| `applica-login-bruteforce` | 5 failed logins for *different* accounts from one address in 10 minutes |
| `applica-login-bruteforce-single-user` | 10 failed logins from one address in 5 minutes |
| `applica-rate-limit-hammering` | 30 rate-limit hits a minute instead of backing off |
| `applica-application-form-abuse` | 5 rejected captchas in 30 minutes |
| `applica-access-denied` | someone with a valid password but no permission (alert only, no ban) |

### Two things to know

⚠️ **`TRUST_PROXY=true` is what makes this useful.** Without it the backend
logs the proxy's address for every request and CrowdSec would ban the proxy.

These lines carry the full IP address, unlike the membership application
audit trail, which deliberately keeps only a shortened one. Defending against
attacks is what the full address is for; it has no other use here, so keep
the log retention of the container as short as the rest of your setup allows.
