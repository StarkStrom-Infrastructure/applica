# Applica

Membership management for clubs: a web app to keep the member list, take
membership applications, run SEPA direct debits and manage the members'
LDAP accounts. The interface is in German and English.

Developed by [GoliathLabs](https://github.com/GoliathLabs).

## What you need

- An LDAP directory with a group for the people allowed to log in. Applica
  writes accounts into it, it does not bring its own.
- PostgreSQL, an SMTP server and a reverse proxy.
- Optional: an OpenID Connect provider (tested with authentik).

It was built for a German university club. Legal texts, dunning rules and
dates follow German law and practice; check them before you use it.

## Features

- Member list, membership applications with signature and PDF, terminations
- LDAP accounts and welcome mails for new members
- SEPA direct debit runs, returns and dunning notices
- Safety instructions that members sign and instructors confirm
- CSV import and export, audit log, "My data" for members

## Try it

Needs Docker with Compose. Builds from the working copy and
starts the app with test data. All ports listen on 127.0.0.1 only; the
logins are public, never put real data into this stack.

```bash
docker compose -f docker-compose.test.yml --env-file .env.test up -d --build
```

Open <http://localhost:3000> and log in with `jdoe` / `test123`. Optional demo
members: `docker exec applica-backend-test bun run db:seed`.

## Run it

[Deployment](docs/5-deployment.md) and [Configuration](docs/4-configuration.md).
Before the first start you need your own secrets and your own legal texts.

## Documentation

- [Features](docs/1-features.md)
- [Development](docs/2-development.md) and [test stack](docs/3-test-stack.md)
- [Configuration](docs/4-configuration.md) and [deployment](docs/5-deployment.md)
- [Membership application](docs/6-membership-application.md),
  [SEPA](docs/8-sepa.md), [instructions](docs/9-instructions.md)
- [Handbuch](docs/handbuch/index.md) (user guide, German)
- [Known issues](docs/7-todo.md)

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately, see
[SECURITY.md](SECURITY.md).

## Credits and license

Applica is developed and maintained by
[GoliathLabs](https://github.com/GoliathLabs), who has written nearly all of
today's code since 2025. It started from
[k3dom/applica](https://github.com/k3dom/applica) by
[k3dom](https://github.com/k3dom). Thank you for the original work, and to
everyone who has contributed.

Licensed under the [GNU General Public License v3.0](LICENSE); the changes
made here also under later versions. Copyright and credits are in
[NOTICE](NOTICE). Third-party licenses are listed
in the app under **About**. Names and logos of clubs are not covered by the
license; use your own.
