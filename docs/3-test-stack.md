# Test stack

`docker-compose.test.yml` runs the complete app locally in Docker, with test
data - built from the working copy, not the published images. The logins are
public and all ports listen on 127.0.0.1 only.

## Quick start

```bash
# start (builds frontend and backend)
docker compose -f docker-compose.test.yml --env-file .env.test up -d --build

# optionally demo members (the backend applies the migrations itself on start)
docker exec applica-backend-test bun run db:seed
```

Then open <http://localhost:3000> and log in with `jdoe` / `test123`.

## Services

| Service | Address | Login |
| --- | --- | --- |
| Frontend | <http://localhost:3000> | `jdoe` / `test123` |
| Backend API | <http://localhost:8080/api> | |
| PostgreSQL | `localhost:5432`, database `applica_test` | `postgres` / `testpass` |
| OpenLDAP | `localhost:389` | `cn=admin,dc=example,dc=com` / `admin123` |
| phpLDAPadmin | <http://localhost:8081> | `cn=admin,dc=example,dc=com` / `admin123` |
| Mailcatcher | <http://localhost:1080> (SMTP on 1025) | |
| OIDC provider (mock) | <http://localhost:8090/applica> | any username |

All mails the backend sends end up in Mailcatcher.

## LDAP

The LDAP server is `osixia/openldap` v2. Inside the container it listens on
3890 (LDAP) and 6360 (LDAPS); outside on 389 and 636.

On first start it loads `bootstrap.ldif`: the groups `members` and
`fieldleader` and the user `jdoe`, who is a field leader. The bootstrap only
runs while the LDAP volumes are empty, so after changing `bootstrap.ldif`
recreate them (this also empties the test database):

```bash
docker compose -f docker-compose.test.yml down -v
docker compose -f docker-compose.test.yml --env-file .env.test up -d
```

!!! note
    `bootstrap.ldif` must not contain a `version: 1` line. The image imports
    all bootstrap files together with `slapadd`, and that line in the middle
    of the import makes it fail.

Search and add entries:

```bash
docker exec applica-ldap-test container run -- ldapsearch -x -H ldap://localhost:3890 \
  -D "cn=admin,dc=example,dc=com" -w admin123 -b dc=example,dc=com

docker cp entries.ldif applica-ldap-test:/tmp/entries.ldif
docker exec applica-ldap-test container run -- ldapadd -x -H ldap://localhost:3890 \
  -D "cn=admin,dc=example,dc=com" -w admin123 -f /tmp/entries.ldif
```

## Single sign-on

The stack runs `mock-oauth2-server` in place of Authentik, and the backend
starts with `AUTH_MODE=both`, so the login page offers the password form and
"Sign in with SSO". On the provider's page, enter the username and the
claims the portal reads:

```json
{ "preferred_username": "jdoe", "name": "John Doe" }
```

The provider derives its issuer from the host name it is called with, so the
backend and the browser have to use the same one. The backend reaches it as
`oidc.local` (a network alias); a browser needs the same mapping, for
example Chromium with:

```bash
chromium --host-resolver-rules="MAP oidc.local 127.0.0.1"
```

`OIDC_ALLOW_INSECURE=true` is set for the mock provider because it only
speaks http. Never set it against a real provider.

## Database

```bash
docker exec -it applica-postgres-test psql -U postgres -d applica_test
```

## Logs, restart, reset

```bash
docker compose -f docker-compose.test.yml logs -f backend   # or frontend, openldap, ...

docker compose -f docker-compose.test.yml restart

# stop (data is kept in volumes)
docker compose -f docker-compose.test.yml stop

# remove everything including the data
docker compose -f docker-compose.test.yml down -v
```

To change settings, edit `.env.test`.
