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
cd backend  && bun run lint && bunx tsc --noEmit && bun run test:isolated
cd frontend && bun run typecheck && bun run lint && bun test && bun run build
```

## Tests

The tests use `bun test` - no test framework to install, it is built into the
runtime. Tests live next to what they cover, in `__tests__` directories. The
backend runs one process per file: in a single process some files disturb each
other and fail.

```bash
cd backend && bun run test:isolated          # everything, one file per process
cd backend && bun test src/common/__tests__  # one directory
cd backend && bun test --watch               # while working on it
```

What is covered so far is the code where a mistake is expensive and quiet:

| Area | Why it is tested |
| --- | --- |
| `common/crypto` | bank details at rest: round trip, a fresh IV each time, a tampered value refused, masking, confirmation tokens |
| `common/logger` | that bank details and passwords never reach a log line |
| `common/redactUrl`, `middleware/requestLog` | that one-time secrets in URLs (confirmation token, OIDC `code`/`state`) never reach a log line |
| `common/clientIp` | that `X-Forwarded-For` is ignored unless `TRUST_PROXY` says otherwise |
| `common/util` | LDAP filter escaping - the only defence against filter injection |
| `common/pngInk` | the signature stays the shape it was, in black |
| `models/member` (payment method) | direct debit by default, transfer needs no bank details, the backend clears them for transfer |
| `utils/paymentMethod` | the CSV column: empty is direct debit, the German words are read, anything else refuses the row |
| `routes/membershipApplication` | the confirmation link: `HEAD` and `GET` never confirm, only the button does; a second confirmation is a success, unknown and expired tokens are errors; mail scanners' `HEAD` doesn't use up the rate limit |
| `common/phone` | which phone numbers are converted to `+49…` and which are left alone - a wrong guess stores somebody else's number |
| `db/phoneCleanup` | the one-off phone cleanup against stand-ins for database and LDAP: dry run writes nothing, a failure rolls back, the report names no number |
| `common/validation` | that a refused member update names the fields it refuses |
| `utils/memberValidation` | the member form's rules mirror the backend, editing doesn't demand what an import never had, the masked IBAN, backend errors mapped back onto the fields |

Anything needing a database or LDAP is covered by the browser tests below
rather than here; the confirmation route test stands the database in with
a stub that answers its two queries.

### Stand-ins in backend tests

Do not use `mock.module`: in a single `bun test` process it stays active for every later file. Swap
the dependency instead and undo it in `afterAll`: `overrideDb(stub)` (`db/db.ts`) and `overrideLdap({...})`
(`ldap.ts`) return a restore function; `withLdap` takes a connector; plain service functions are replaced
with `spyOn(await import('../x'), 'fn')` and `mockRestore()`. LDAP settings come from the environment plus
`resetConfig()`, not from a mocked `ldapConfig`.

### Browser tests

`e2e/` drives the real thing against the [test stack](3-test-stack.md),
which has to be running:

```bash
docker compose -f docker-compose.test.yml --env-file .env.test up -d
cd e2e && bun install && bunx playwright install chromium
bun run test              # all of it, about 30 seconds
bun run test:headed       # watch it happen
bun run report            # the report of the last run
```

| Spec | What it covers |
| --- | --- |
| `membership-application` | the whole way: public form, the declarations in full, signature, captcha, confirmation mail, the board accepting, the masked IBAN, the PDF coming back |
| `exports` | both CSV exports, the SEPA date format, the split, unusable IBANs named |
| `accessibility` | contrast on login, application form, members and applications |
| `member-edit` | saving an imported member with a phone number without country code: the field is marked, the summary names it, the suggested number fixes it |
| `member-create` | the new-member dialog lists courses and fields and suggests the next membership number (it is mounted open, so loading on "opened" never fired) |
| `payment-method` | switching a member to transfer: the bank fields go, the stored bank details are deleted, the SEPA run lists the member as left out |

The suite signs in once and reuses the session, and the API helpers reuse
one token - the login route allows ten attempts a minute, and a suite that
signs in per test walks into its own rate limit.

⚠️ The public form allows five submissions per address per hour. Running
the suite repeatedly hits that; restart the backend to clear it
(`docker compose -f docker-compose.test.yml --env-file .env.test restart backend`).
The test says so when it happens rather than reporting a missing element.

It runs in CI as its own workflow, because starting the stack takes minutes
where the other checks take seconds.

## Screenshots

The pictures in the [user guide](handbuch/index.md) (`docs/assets/screenshots/`)
are generated, never taken by hand:

```bash
cd e2e && bun install && bunx playwright install chromium
bun run screenshots       # needs Docker and Node 22+; takes a few minutes
```

`e2e/screenshots/take.mjs` starts the [test stack](3-test-stack.md) as its own
compose project (`compose.yml` next to it sets the fictional club
"Musterverein", a board group and the instructors), seeds fixed dummy data
(`ldap.ldif`; legal texts from `docs/examples/legal-texts/`), signs in as member, instructor, field leader
and board, photographs every page in light and dark mode and removes the
stack again. Only the PNG files change. A running test stack has to be
stopped first (same ports). `--keep` leaves the stack up, `--reuse` skips
start and seeding of such a stack, `--only=board,member` takes a few groups.

Dates that come from the clock (signature day, SEPA collection date, audit
log times) differ from run to run. The workflow `.github/workflows/screenshots.yml`
runs the script on every release and weekly, and opens a pull request when
pictures changed. A new page for the guide needs a new shot in `take.mjs`
(`GROUPS`) and no more.

## Security and lint workflows

Besides the build, CI runs these on every pull request:

| Check | What it does | Run locally |
| --- | --- | --- |
| gitleaks | Scans the whole history for secrets (`.gitleaks.toml`) | `docker run --rm -v $PWD:/repo zricethezav/gitleaks git /repo --config /repo/.gitleaks.toml` |
| typos | Spell check; German texts are excluded (`.typos.toml`) | `pip install typos && typos` |
| bun audit | Fails on advisories in production dependencies; all dependencies are reported only | `bun audit --prod` in `backend/` and `frontend/` |
| CodeQL | Static analysis of the TypeScript and the workflows | GitHub only |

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
[GitHub release](https://github.com/StarkStrom-Infrastructure/applica/releases) with notes
generated from the merged pull requests (grouped by `.github/release.yml`).

If GitHub Actions is unavailable, `scripts/release-local.sh build|push 1.2.0`
builds the images like the workflow (`build` loads them locally, `push` also
pushes them to the registry; needs Docker, `gh` and write access to the
packages). Then tag the built commit, push the tag and run
`gh release create v1.2.0 --verify-tag --generate-notes`.
`push` publishes only after both images were built, and refuses a version older than an existing tag.

## Third-party licenses

The About page lists all third-party dependencies from
`frontend/public/licenses.json`. The file is not in git: CI generates it in the
build job right before the frontend image is built, so dependency updates need
no extra commit. For the About page in local development, generate it
**from a clean install** - the script scans `node_modules`, so leftovers from
earlier installs end up in the file:

```bash
rm -rf backend/node_modules frontend/node_modules
(cd backend && bun install --frozen-lockfile)
cd frontend && bun install --frozen-lockfile && bun run licenses:generate
```
