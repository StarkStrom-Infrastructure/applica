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

describe.skipIf(!TEST_DB)('SEPA run creation and the connection pool (TEST_DATABASE_URL)', () => {
  let db: typeof import('../../db/index')['db']
  let schema: typeof import('../../db/schema')
  let restoreDb: () => void
  let runs: typeof import('../sepaRuns')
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
    runs = await import('../sepaRuns')
  })

  beforeEach(async () => {
    await db.delete(schema.sepaRuns)
    await db.delete(schema.members)
  })

  afterAll(async () => {
    await (await import('../auditLog')).flushAuditLog()
    restoreDb()
  })

  test('as many parallel creates as pool connections all finish', async () => {
    await db.insert(schema.members).values({ firstName: 'S', lastName: 'R', membershipStartDate: '2020-01-01' })
    const day = new Date(Date.now() + 40 * 86_400_000)
    while (day.getUTCDay() !== 3) day.setUTCDate(day.getUTCDate() + 1)
    const collectionDate = day.toISOString().slice(0, 10)
    // postgres.js keeps 10 connections
    const all = Promise.allSettled(Array.from({ length: 12 }, (_, i) => runs.createRun({ collectionDate, amountCents: 1500, remittanceInfo: `r${i}` }, 'board')))
    const done = await Promise.race([all.then(() => true), new Promise((r) => setTimeout(() => r(false), 10_000))])
    expect(done).toBe(true)
  }, 20_000)
})
