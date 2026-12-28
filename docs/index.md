# Applica

Applica is the membership management of a club: a web app for the
club's field leaders to keep the member list, handle terminations and SEPA
direct debits, and manage the members' LDAP accounts.

It consists of a Nuxt frontend (Vue, Element Plus) and a Hono backend on bun,
with PostgreSQL for the member data and an existing LDAP directory for the
accounts and the login.

- [Handbuch](handbuch/index.md) - the user guide (German)
- [Features](1-features.md) - what the app does
- [Development](2-development.md) - running frontend and backend locally
- [Test stack](3-test-stack.md) - the complete app in Docker, with test data
- [Configuration](4-configuration.md) - all environment variables
- [Deployment](5-deployment.md) - running it in production
- [Membership application](6-membership-application.md) - how the online application works
- [SEPA direct debit](8-sepa.md) - runs, return debits, file format
- [Instructions](9-instructions.md) - safety instructions with signature
- [Known issues & TODO](7-todo.md) - what's deliberately postponed

The source code is on [GitHub](https://github.com/StarkStrom-Infrastructure/applica).
