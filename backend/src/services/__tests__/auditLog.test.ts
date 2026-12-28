// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { resetConfig } from '../../config'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'

/**
 * The audit log is persisted without ever breaking the audited action, and
 * the retention job prunes old rows only. The failure test runs anywhere; the
 * database tests need TEST_DATABASE_URL (a throwaway PostgreSQL).
 */
const TEST_DB = process.env['TEST_DATABASE_URL']
const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: TEST_DB ?? 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  LDAP_BOARD_DN: 'cn=board,dc=example,dc=org',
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

const { overrideDb } = await import('../../db/db')
const { useAuditLog, flushAuditLog, deleteAuditLogOlderThan, listAuditLog } = await import('../auditLog')

describe('a failing database', () => {
  test('does not break the audited action and logs no payload', async () => {
    const restore = overrideDb({
      insert: () => ({
        values: () => Promise.reject(new Error('connection refused')),
      }),
    })
    const lines: string[] = []
    const realError = console.error
    const realLog = console.log
    console.error = (...a: unknown[]): void => void lines.push(a.join(' '))
    console.log = (...a: unknown[]): void => void lines.push(a.join(' '))
    try {
      expect(() => useAuditLog().logMemberDeleted(123, 'M-0123', 'boss')).not.toThrow()
      await flushAuditLog()
    } finally {
      console.error = realError
      console.log = realLog
      restore()
    }
    const failure = lines.find((l) => l.includes('could not be stored'))
    expect(failure).toBeDefined()
    expect(failure).toContain('MEMBER_DELETED')
    expect(failure).not.toContain('M-0123')
  })

  test('a synchronously throwing database is caught as well', async () => {
    const restore = overrideDb({
      insert: (): never => {
        throw new Error('boom')
      },
    })
    try {
      expect(() => useAuditLog().logMemberDeleted(1, 'M-1', 'boss')).not.toThrow()
      await flushAuditLog()
    } finally {
      restore()
    }
  })
})

describe('logins', () => {
  test('a successful login is not stored, a failed one is', async () => {
    const stored: string[] = []
    const restore = overrideDb({
      insert: () => ({
        values: (v: { action: string }) => {
          stored.push(v.action)
          return Promise.resolve()
        },
      }),
    })
    try {
      useAuditLog().logAuthenticationAttempt('nora', true)
      useAuditLog().logAuthenticationAttempt('nora', false, 'Invalid credentials')
      await flushAuditLog()
    } finally {
      restore()
    }
    expect(stored).toEqual(['AUTH_FAILED'])
  })
})

describe.skipIf(!TEST_DB)('audit_log in PostgreSQL (TEST_DATABASE_URL)', () => {
  let db: typeof import('../../db/index')['db']
  let schema: typeof import('../../db/schema')
  let restoreDb: () => void

  beforeAll(async () => {
    const { drizzle } = await import('drizzle-orm/postgres-js')
    const postgres = (await import('postgres')).default
    schema = await import('../../db/schema')
    db = drizzle(postgres(TEST_DB as string), { schema })
    restoreDb = overrideDb(db)
    const { sql } = await import('drizzle-orm')
    await db.execute(sql.raw('DROP SCHEMA public CASCADE; CREATE SCHEMA public'))
    const dir = new URL('../../db/migrations/', import.meta.url)
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
      for (const stmt of readFileSync(new URL(f, dir), 'utf8').split('--> statement-breakpoint')) await db.execute(sql.raw(stmt))
    }
  })
  afterAll(() => restoreDb())
  beforeEach(async () => {
    await db.delete(schema.auditLog)
  })

  test('events are stored with actor, action, target and metadata only', async () => {
    const audit = useAuditLog()
    audit.logApplicationBankDetailsRead(4, 'boss')
    audit.logMemberUpdated(4, 'M-0004', ['iban', 'bic'], 'boss')
    audit.logAuthenticationAttempt('mistyped-password', false, 'Invalid credentials', '203.0.113.9')
    await flushAuditLog()

    const rows = await db.select().from(schema.auditLog)
    expect(rows).toHaveLength(3)
    const byAction = Object.fromEntries(rows.map((r) => [r.action, r]))
    expect(byAction['APPLICATION_BANK_DETAILS_READ']).toMatchObject({ actorUid: 'boss', targetType: 'application', targetIds: [4] })
    expect(byAction['MEMBER_UPDATED']).toMatchObject({ actorUid: 'boss', targetIds: [4], details: { changedFields: ['iban', 'bic'] } })
    expect(byAction['AUTH_FAILED']).toMatchObject({ actorUid: 'anonymous' })
    const text = JSON.stringify(rows)
    expect(text).not.toContain('mistyped-password')
    expect(text).not.toContain('203.0.113.9')
    expect(rows[0]?.createdAt).toBeInstanceOf(Date)
  })

  test('jobs are recorded as system', async () => {
    useAuditLog().logMemberDeleted(9, 'M-0009')
    await flushAuditLog()
    expect((await db.select().from(schema.auditLog))[0]?.actorUid).toBe('system')
  })

  test('retention deletes old rows only', async () => {
    const monthsAgo = (m: number): Date => {
      const d = new Date()
      d.setMonth(d.getMonth() - m)
      return d
    }
    await db.insert(schema.auditLog).values([
      { action: 'OLD', actorUid: 'boss', createdAt: monthsAgo(25) },
      { action: 'RECENT', actorUid: 'boss', createdAt: monthsAgo(23) },
      { action: 'NEW', actorUid: 'boss' },
    ])
    expect(await deleteAuditLogOlderThan(24)).toBe(1)
    const left = (await db.select().from(schema.auditLog)).map((r) => r.action).sort()
    expect(left).toEqual(['NEW', 'RECENT'])
  })

  test('the listing is newest first, filters and pages', async () => {
    await db.insert(schema.auditLog).values([
      { action: 'A', actorUid: 'boss', createdAt: new Date('2026-01-01T10:00:00Z') },
      { action: 'B', actorUid: 'boss', createdAt: new Date('2026-02-01T10:00:00Z') },
      { action: 'A', actorUid: 'boss', createdAt: new Date('2026-03-01T10:00:00Z') },
    ])
    const all = await listAuditLog({ limit: 2, offset: 0 })
    expect(all.total).toBe(3)
    expect(all.items.map((r) => r.createdAt.toISOString().slice(0, 7))).toEqual(['2026-03', '2026-02'])
    const onlyA = await listAuditLog({ action: 'A', limit: 10, offset: 1 })
    expect(onlyA.total).toBe(2)
    expect(onlyA.items).toHaveLength(1)
    const ranged = await listAuditLog({ from: new Date('2026-01-15T00:00:00Z'), to: new Date('2026-02-15T00:00:00Z'), limit: 10, offset: 0 })
    expect(ranged.items.map((r) => r.action)).toEqual(['B'])
  })
})
