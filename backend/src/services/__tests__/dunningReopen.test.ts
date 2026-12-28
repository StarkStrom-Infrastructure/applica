// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resetConfig } from '../../config'

// Needs PostgreSQL (TEST_DATABASE_URL, a throwaway database).
const TEST_DB = process.env['TEST_DATABASE_URL']
const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: TEST_DB ?? 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  SEPA_CREDITOR_ID: 'DE98ZZZ09999999999',
  SEPA_CREDITOR_IBAN: 'DE02120300000000202051',
})) {
  if (key === 'DATABASE_URL' && TEST_DB) process.env[key] = value
  else if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()
afterAll(() => {
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

describe.skipIf(!TEST_DB)('reopening a dunning case (TEST_DATABASE_URL)', () => {
  let db: typeof import('../../db/index')['db']
  let schema: typeof import('../../db/schema')
  let restoreDb: () => void
  let dunning: typeof import('../dunningService')
  beforeAll(async () => {
    const { drizzle } = await import('drizzle-orm/postgres-js')
    const postgres = (await import('postgres')).default
    const { sql } = await import('drizzle-orm')
    schema = await import('../../db/schema')
    db = drizzle(postgres(TEST_DB as string), { schema })
    restoreDb = (await import('../../db/db')).overrideDb(db)
    await db.execute(sql.raw('DROP SCHEMA public CASCADE; CREATE SCHEMA public'))
    const dir = new URL('../../db/migrations/', import.meta.url)
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      for (const stmt of readFileSync(new URL(f, dir), 'utf8').split('--> statement-breakpoint')) await db.execute(sql.raw(stmt))
    }
    dunning = await import('../dunningService')
  })

  beforeEach(async () => {
    await db.delete(schema.dunningCases)
    await db.delete(schema.members)
  })

  afterAll(async () => {
    await (await import('../auditLog')).flushAuditLog()
    restoreDb()
  })

  test('is refused while another open case covers the semester', async () => {
    const [m] = await db.insert(schema.members).values({ firstName: 'D', lastName: 'U', membershipStartDate: '2020-01-01' }).returning()
    const signer = { uid: 'board', name: 'Board' } as never
    const input = { semesters: ['WS 2025/26'], amountCents: 3000, stage: 1, firstSentOn: '2026-01-10', firstDueDate: '2026-02-01', channel: 'email' } as never
    const first = await dunning.recordManualCase(m!.id, input, signer)
    await dunning.setStatus(first.id, 'cancelled', 'board')
    await dunning.recordManualCase(m!.id, input, signer)
    await expect(dunning.setStatus(first.id, 'open', 'board', 'again')).rejects.toMatchObject({ status: 409 })
  })
})
