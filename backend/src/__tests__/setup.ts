// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The variables the backend needs to start (src/config.ts), so that unit
 * tests of a single module can read the configuration without setting them
 * all. Values that a test sets itself win only if it overrides them.
 */
for (const [name, value] of Object.entries({
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  SMTP_FROM_NAME: 'Applica Test',
  SMTP_FROM_EMAIL: 'noreply@example.org',
  SMTP_REPLY_TO: 'board@example.org',
})) {
  process.env[name] ??= value
}

import { setDefaultTimeout } from 'bun:test'

// Database hooks run all migrations; 5 s is not enough on a busy machine
setDefaultTimeout(30_000)
