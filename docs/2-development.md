# Development

Frontend and backend run locally with `bun run dev`; PostgreSQL, OpenLDAP and
Mailcatcher come from the [test stack](3-test-stack.md). The project uses
[bun](https://bun.sh) throughout - not npm.

## 1. Start the services

```bash
docker compose -f docker-compose.test.yml --env-file .env.test up -d postgres openldap mailcatcher
```

This starts only the containers the app needs, with the LDAP test data from
`bootstrap.ldif` (login `jdoe` / `test123`).

## 2. Backend (`localhost:8080/api`)

```bash
cd backend
bun install
bun run db:migrate   # first start, and after pulling new migrations
bun run db:seed      # optional: demo members
bun run dev
```

The backend reads `backend/.env.development`, which already points at the
test stack's containers.

## 3. Frontend (`localhost:3000`)

```bash
cd frontend
bun install
bun run dev
```

Log in with `jdoe` / `test123`. Mails sent by the backend show up in
Mailcatcher at <http://localhost:1080>.

## Checks

Run these before opening a pull request - CI runs the same checks, and
builds the frontend as part of the Docker image:

```bash
cd backend && bun run lint && bunx tsc --noEmit
cd frontend && bun run lint && bun run build
```

## Security and lint workflows

Besides the build, CI runs these on every pull request:

| Check | What it does | Run locally |
| --- | --- | --- |
| gitleaks | Scans the whole history for secrets (`.gitleaks.toml`) | `docker run --rm -v $PWD:/repo zricethezav/gitleaks git /repo --config /repo/.gitleaks.toml` |
| typos | Spell check; German texts are excluded (`.typos.toml`) | `pip install typos && typos` |
| bun audit | Fails on advisories in production dependencies; all dependencies are reported only | `bun audit --prod` in `backend/` and `frontend/` |
| CodeQL | Static analysis of the TypeScript and the workflows | runs only once the repository is public |

Once a week, Trivy additionally scans the published images and fails on
high or critical vulnerabilities that already have a fix - rebuilding the
images (any push to `master`) picks those fixes up.

Advisories in transitive frontend dependencies are fixed with `overrides` in
`frontend/package.json`.

## Database migrations

The schema lives in `backend/src/db/schema.ts`. After changing it, generate
a migration and apply it:

```bash
cd backend
bun run db:generate
bun run db:migrate
```

## Releases

Versions follow [semantic versioning](https://semver.org): `MAJOR.MINOR.PATCH`.
To release, tag the commit on `master` and push the tag:

```bash
git checkout master && git pull
git tag v1.2.0
git push origin v1.2.0
```

CI then builds the images, tags them `1.2.0`, `1.2` and `1`, and creates the
[GitHub release](https://github.com/GoliathLabs/applica/releases) with notes
generated from the merged pull requests (grouped by `.github/release.yml`).

## Third-party licenses

The About page lists all third-party dependencies from
`frontend/public/licenses.json`. After changing dependencies, regenerate it
**from a clean install** - the script scans `node_modules`, so leftovers from
earlier installs end up in the file and CI rejects it as stale:

```bash
rm -rf backend/node_modules frontend/node_modules
(cd backend && bun install --frozen-lockfile)
cd frontend && bun install --frozen-lockfile && bun run licenses:generate
```
