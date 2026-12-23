# `Applica` 👥

Membership management for clubs: a web app for the club's field
leaders to keep the member list, handle terminations and SEPA direct debits,
and manage the members' LDAP accounts.

## Features

- Member list with search, filters and a menu of actions per member
- New members get an LDAP account and a welcome mail automatically
- Terminations with the statutory end date and a PDF confirmation
- Bulk termination and deletion, with safeguards against accidents
- Create, link and unlink LDAP accounts; manage all LDAP users
- CSV import with automatic LDAP matching, CSV and SEPA direct debit export
- Instructions (Unterweisungen): members sign on "My data", instructors confirm, validity and versions, paper entries by the board
- Login restricted to the LDAP field leader group, audit log of all changes
- German and English, light and dark mode, WCAG 2.1 AA colors

## Documentation

**[goliathlabs.github.io/applica](https://goliathlabs.github.io/applica/)**
(source in [`docs/`](docs/))

- [Handbuch](docs/handbuch/index.md) (user guide, German)
- [Features](docs/1-features.md)
- [Development](docs/2-development.md)
- [Test stack](docs/3-test-stack.md) - the complete app in Docker, with test data
- [Configuration](docs/4-configuration.md)
- [Deployment](docs/5-deployment.md)
- [Membership application (spec)](docs/6-membership-application.md)
- [SEPA direct debit](docs/8-sepa.md)
- [Instructions](docs/9-instructions.md)
- [Known issues & TODO](docs/7-todo.md)

## Quick start

Try the complete app locally with Docker:

```bash
docker compose -f docker-compose.test.yml --env-file .env.test up -d --build
```

Open <http://localhost:3000> and log in with `jdoe` / `test123`. See the
[test stack docs](docs/3-test-stack.md) for all services and logins.

## License & Acknowledgments

Applica is licensed under the [GNU General Public License v3.0](LICENSE).

This project is based on [k3dom/applica](https://github.com/k3dom/applica) by [k3dom](https://github.com/k3dom); thank you for the original work. It has since been extended and is maintained independently by GoliathLabs.

A list of third-party dependencies and their licenses is available in the app under **Avatar menu → About** (generated with `bun run licenses:generate`, see [Development](docs/2-development.md#third-party-licenses)).
