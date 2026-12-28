// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { PgDialect } from 'drizzle-orm/pg-core'
import { expiredApplications } from '../retention'

const query = (status: 'unconfirmed' | 'rejected'): { sql: string; params: unknown[] } => new PgDialect().sqlToQuery(expiredApplications(status, 14, new Date('2027-01-15T00:00:00Z'))!)

describe('application retention', () => {
  test('an unconfirmed application with a running confirmation link is kept', () => {
    const { sql, params } = query('unconfirmed')
    expect(sql).toContain('"confirmation_expires_at" <')
    expect(params).toContain('2027-01-15T00:00:00.000Z')
  })

  test('a rejected application only depends on its age', () => {
    expect(query('rejected').sql).not.toContain('confirmation_expires_at')
  })
})
