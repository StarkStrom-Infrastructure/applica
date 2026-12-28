# Known issues & TODO

Things deliberately postponed, and why.

## UnoCSS pinned to `~66.9.2`

`unocss` and `@unocss/nuxt` are pinned in `frontend/package.json`, and
Dependabot ignores versions from 66.10 on (`.github/dependabot.yml`).

**Why:** from 66.10, `@unocss/inspector` depends on `devframe`, which needs
h3 v2, while Nuxt uses h3 v1. The Docker image runs `bun run build` under the
bun runtime (it has no Node), and bun applies the `paths` of Nuxt's generated
`.nuxt/tsconfig.json` to files inside `node_modules` too. So `devframe` gets
the root h3 v1 instead of its own h3 v2, and the build fails:

```
Nuxt build error: SyntaxError: Export named 'defineHandler' not found in module '.../node_modules/h3/dist/index.cjs'
```

Building with Node (`bunx nuxt build`) works, which hides the problem
locally. To reproduce: `cd frontend && bun --bun run build`.

**Done when** one of these holds:

- bun no longer applies tsconfig `paths` to `node_modules`,
- Nuxt moves to h3 v2 (Nuxt 5 / Nitro 3), or
- the frontend build in the Dockerfile runs under Node instead of bun.

Then remove the pin and the ignore rule, update, and check
`bun --bun run build`.

## TypeScript 7 held back

Both apps stay on TypeScript 6. The tooling around them doesn't support TS 7
yet: `typescript-eslint` stops with "does not support TS 7.0", and `vue-tsc`
can't find `typescript/lib/tsc`. Update once both do, and close Dependabot's
pull request for the major update until then.

## Drop the old confirmation route

`GET /membership-applications/confirm?token=…` only redirects to the
confirmation page with the button (`/mitgliedsantrag/bestaetigen`). Mails
sent before that page existed still link to it.

**Done when** the release with the button has been in production for more
than seven days - the links of older mails have expired by then. Remove the
route and its test.

## LDAP image of the test stack is an alpha

The test stack uses `osixia/openldap:2.6.10-alpha` - v1 hasn't been
maintained since 2021. Switch to a stable v2 once there is one. This only
affects the test stack; production uses an external LDAP server.

## No unique index on `members.ldap_uid`

An existing database may have uids linked to two active records, where a
unique index would fail its migration. Linking a taken uid is refused in the code and
`/api/me` answers 409 `member_ambiguous` instead of guessing.

**Done when** `bun run db:duplicate-ldap-uids` reports 0: then add a unique
index on `ldap_uid` (NULLs stay allowed).
