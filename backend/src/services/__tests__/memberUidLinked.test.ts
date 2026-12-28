// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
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

const added: string[] = []
const client = { add: async (dn: string) => void added.push(dn), del: async () => {}, modify: async () => {} }
// Only with a database: module mocks leak into other files of a shared process
if (TEST_DB) {
  mock.module('../../ldap', () => ({ getLdapClient: async () => client, safeUnbind: async () => {}, ldapConfig: { peopleOu: 'ou=people', baseDn: 'dc=x', defaultGroups: [] } }))
  mock.module('../ldapUserService', () => ({ getLdapUserByUid: async () => null, getGroupDnsOfUid: async () => [], isListedByDn: async () => false, searchLdapUsers: async () => [], setUserPassword: async () => {}, getLdapEntryUuid: async () => 'uuid' }))
}
afterAll(() => {
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

describe.skipIf(!TEST_DB)('new member and a stale LDAP link (TEST_DATABASE_URL)', () => {
  let db: typeof import('../../db/index')['db']
  let schema: typeof import('../../db/schema')
  let restoreDb: () => void
  let service: typeof import('../memberService')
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
    service = await import('../memberService')
  })

  beforeEach(async () => {
    await db.delete(schema.members)
    added.length = 0
  })

  afterAll(async () => {
    await (await import('../auditLog')).flushAuditLog()
    restoreDb()
  })

  test('the uid of another record is skipped although LDAP no longer has it', async () => {
    await db.insert(schema.members).values({ firstName: 'Old', lastName: 'Muster', membershipStartDate: '2020-01-01', ldapUid: 'MMuster' })
    const created = await service.createMember({ firstName: 'Max', lastName: 'Muster', membershipStartDate: '2026-01-01' } as never)
    expect(created.ldapUid).toBe('mmuster1')
  })
})
