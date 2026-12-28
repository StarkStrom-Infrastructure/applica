// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { resetConfig } from '../../config'
import { readdirSync, readFileSync } from 'node:fs'

// The pure checks run anywhere; the rest needs TEST_DATABASE_URL (a
// throwaway PostgreSQL) and replaces LDAP by a stand-in that knows uuids.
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
  FRONTEND_ORIGIN: 'https://portal.example.org',
})) {
  if (key === 'DATABASE_URL' && TEST_DB) process.env[key] = value
  else if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

// uid -> entryUUID of the directory right now
const directory: Record<string, string> = {}
const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => ({
    search: async (_dn: string, opts: { filter: string }): Promise<unknown> => {
      const uid = /^\(uid=(.*)\)$/.exec(opts.filter)?.[1] ?? ''
      return { searchEntries: directory[uid] ? [{ dn: `uid=${uid}`, entryUUID: directory[uid] }] : [] }
    },
    unbind: async (): Promise<void> => undefined,
  }) as never,
  safeUnbind: async (): Promise<void> => undefined,
})
afterAll(() => {
  restoreLdap()
  restoreDb?.()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const memberService = await import('../memberService')
const { logger } = await import('../../common/logger')
type Import = Parameters<typeof memberService.bulkCreateMembersFromImport>[0][number]

describe('import date validation', () => {
  const valid = memberService.isValidDateFormat
  test('real calendar days only', () => {
    expect(valid('2026-02-28')).toBe(true)
    expect(valid('2024-02-29')).toBe(true)
    expect(valid('2026-02-31')).toBe(false)
    expect(valid('2025-02-29')).toBe(false)
    expect(valid('2026-04-31')).toBe(false)
    expect(valid('2026-13-01')).toBe(false)
    expect(valid('2026-00-10')).toBe(false)
    expect(valid('26-01-01')).toBe(false)
  })
  test('empty is fine', () => {
    expect(valid('')).toBe(true)
    expect(valid(null)).toBe(true)
  })
})

let restoreDb: (() => void) | undefined

describe.skipIf(!TEST_DB)('members in PostgreSQL (TEST_DATABASE_URL)', () => {
  let db: typeof import('../../db/index')['db']
  let schema: typeof import('../../db/schema')
  let eq: typeof import('drizzle-orm')['eq']

  const row = (over: Partial<Import> = {}): Import =>
    ({
      firstName: 'Erika',
      lastName: 'Muster',
      membershipType: 'regular',
      membershipStartDate: '2024-01-01',
      paymentMethod: 'transfer',
      ...over,
    }) as Import

  beforeAll(async () => {
    const { drizzle } = await import('drizzle-orm/postgres-js')
    const postgres = (await import('postgres')).default
    schema = await import('../../db/schema')
    db = drizzle(postgres(TEST_DB as string), { schema })
    restoreDb = (await import('../../db/db')).overrideDb(db)
    const orm = await import('drizzle-orm')
    eq = orm.eq
    await db.execute(orm.sql.raw('DROP SCHEMA public CASCADE; CREATE SCHEMA public'))
    const dir = new URL('../../db/migrations/', import.meta.url)
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
      for (const stmt of readFileSync(new URL(f, dir), 'utf8').split('--> statement-breakpoint')) await db.execute(orm.sql.raw(stmt))
    }
  })

  afterEach(async () => {
    for (const k of Object.keys(directory)) delete directory[k]
    await db.delete(schema.membershipApplications)
    await db.delete(schema.members)
  })

  describe('import', () => {
    test('bad rows come back by row number, good rows are imported, the log has no data', async () => {
      const warn = spyOn(logger, 'warn')
      const result = await memberService.bulkCreateMembersFromImport([
        row({ firstName: 'Gut', emailPrivate: 'gut@example.org' }),
        row({ firstName: 'Datum', lastName: 'Geheim', birthDate: '2026-02-31' }),
        row({ firstName: 'Liste', emailPrivate: 'a@example.org, b@example.org' }),
        row({ firstName: 'Leer', emailPrivate: '  ' }),
      ])
      expect(result.created.map((m) => m.firstName)).toEqual(['Gut', 'Leer'])
      expect(result.errors).toEqual([
        { row: 2, message: 'birthDate is not a valid date (expected YYYY-MM-DD)' },
        { row: 3, message: 'emailPrivate is not a single valid email address' },
      ])
      expect(result.created[1]?.emailPrivate).toBeNull()
      const logged = JSON.stringify(warn.mock.calls)
      expect(logged).toContain('"rows":[2,3]')
      for (const secret of ['Geheim', 'Datum', 'a@example.org', '2026-02-31']) expect(logged).not.toContain(secret)
      warn.mockRestore()
    })

    test('a file where every row fails is rejected with the row errors', async () => {
      const rejected = memberService.bulkCreateMembersFromImport([row({ membershipEndDate: '2026-02-30' })])
      await expect(rejected).rejects.toBeInstanceOf(memberService.ImportRowsRejected)
      await expect(rejected).rejects.toMatchObject({ errors: [{ row: 1 }] })
    })

    test('the number of rows is capped', async () => {
      const many = Array.from({ length: memberService.MAX_IMPORT_ROWS + 1 }, () => row())
      await expect(memberService.bulkCreateMembersFromImport(many)).rejects.toMatchObject({ status: 400 })
      expect(await db.select().from(schema.members)).toHaveLength(0)
    })
  })

  describe('LDAP link and entryUUID', () => {
    const add = async (): Promise<number> =>
      ((await db.insert(schema.members).values({ firstName: 'A', lastName: 'B', membershipStartDate: '2024-01-01' }).returning({ id: schema.members.id }))[0] as { id: number }).id
    const stored = async (id: number): Promise<{ ldapUid: string | null; ldapEntryUuid: string | null }> =>
      (await db.select().from(schema.members).where(eq(schema.members.id, id)))[0] as never

    test('linking stamps the entryUUID, unlinking clears both', async () => {
      directory['abuch'] = 'uuid-1'
      const id = await add()
      await memberService.linkLdapUser(id, 'abuch')
      expect(await stored(id)).toMatchObject({ ldapUid: 'abuch', ldapEntryUuid: 'uuid-1' })
      await memberService.unlinkLdapUser(id)
      expect(await stored(id)).toMatchObject({ ldapUid: null, ldapEntryUuid: null })
    })

    test('own record: honoured while the entry is the same, refused once the uid is reused', async () => {
      directory['abuch'] = 'uuid-1'
      const id = await add()
      await memberService.linkLdapUser(id, 'abuch')
      expect(await memberService.getOwnMember('abuch')).toMatchObject({ firstName: 'A' })

      // Account deleted and recreated under the same uid
      directory['abuch'] = 'uuid-2'
      expect(await memberService.getOwnMember('abuch')).toBe('mismatch')
      // Account gone
      delete directory['abuch']
      expect(await memberService.getOwnMember('abuch')).toBe('mismatch')
    })

    test('a link without entryUUID is stamped by the next lookup', async () => {
      const id = await add()
      await db.update(schema.members).set({ ldapUid: 'abuch' }).where(eq(schema.members.id, id))
      directory['abuch'] = 'uuid-9'
      expect(await memberService.getOwnMember('abuch')).toMatchObject({ firstName: 'A' })
      expect((await stored(id)).ldapEntryUuid).toBe('uuid-9')
    })
  })

  describe('retention', () => {
    const insertApplication = async (reviewedAt: Date | null, createdAt: Date): Promise<number> => {
      const [r] = await db
        .insert(schema.membershipApplications)
        .values({
          status: 'rejected',
          firstName: 'A', lastName: 'B', birthDate: '2000-01-01', street: 's', houseNumber: '1', postalCode: '80000', city: 'M',
          emailPrivate: 'a@example.org', signedPlace: 'M', signedAt: '2026-01-01', accountHolder: 'A B', reviewedAt, createdAt,
        } as never)
        .returning({ id: schema.membershipApplications.id })
      return (r as { id: number }).id
    }
    const daysAgo = (n: number): Date => new Date(Date.now() - n * 86_400_000)

    test('the cutoff for rejected applications counts from the decision', async () => {
      const { runRetention } = await import('../retention')
      const recentlyRejected = await insertApplication(daysAgo(10), daysAgo(400))
      const longRejected = await insertApplication(daysAgo(200), daysAgo(400))
      const noReview = await insertApplication(null, daysAgo(400))
      const result = await runRetention()
      expect(result.rejected).toBe(2)
      const left = (await db.select().from(schema.membershipApplications)).map((a) => a.id)
      expect(left).toEqual([recentlyRejected])
      expect(left).not.toContain(longRejected)
      expect(left).not.toContain(noReview)
    })
  })
})
