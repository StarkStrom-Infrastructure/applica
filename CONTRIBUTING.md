# Contributing

Issues and pull requests are welcome, in English or German. Security problems
go through [SECURITY.md](SECURITY.md) instead.

## Set up

[Development](docs/2-development.md) describes how to run backend and frontend
with [bun](https://bun.sh) (not npm). The version is in `.bun-version`.

## Pull requests

- Open an issue first for larger changes.
- Branch from `master`, one topic per pull request.
- Commit messages as `type(scope): what changes`, for example
  `fix(sepa): ...`.
- Run `make check`. CI also checks spelling, secrets and dependencies.
- New environment variables go into `.env.example`, `docker-compose.yml` and
  [Configuration](docs/4-configuration.md).
- Schema changes need a generated migration (`bun run db:generate`).
- UI text goes into both languages.

## Data

Never commit real names, addresses, mail addresses, bank details, passwords,
tokens or database dumps, not in code, tests, screenshots or issues. Use
`example.org` and made-up people.

## License

Contributions are licensed under the GNU GPL, version 3 or later (see
[LICENSE](LICENSE) and [NOTICE](NOTICE)).

New source files start with the two SPDX lines (copyright holder and license) that
the other files have. Add your own name or handle there if you like.
