// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resetConfig } from '../../config'

/** Storing missing entryUUIDs: the verdict runs anywhere, the job needs TEST_DATABASE_URL. All data is made up. */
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

let directory: Record<string, Array<Record<string, unknown>>> = {}
let onSearch: () => Promise<void> = async () => undefined
const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => ({
    search: async (_dn: string, opts: { filter: string }): Promise<unknown> => {
      await onSearch()
      return { searchEntries: directory[/^\(uid=(.*)\)$/.exec(opts.filter)?.[1] ?? ''] ?? [] }
    },
    unbind: async (): Promise<void> => undefined,
  }) as never,
  safeUnbind: async (): Promise<void> => undefined,
})
let restoreDb: (() => void) | undefined
afterAll(() => {
  restoreLdap()
  restoreDb?.()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const { judgeLink, backfillEntryUuids } = await import('../entryUuidBackfill')
type Linked = Parameters<typeof judgeLink>[0]

const member = (over: Partial<Linked> = {}): Linked => ({
  id: 1, ldapUid: 'emuster', entryUuid: null, endDate: '2026-03-31', firstName: 'Erika', lastName: 'Müller-Groß', emails: ['erika@example.org'], ...over,
})
const entry = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  entryUUID: 'uuid-1', createTimestamp: '20240101120000Z', mail: 'emuster@club.example', givenName: 'Erika', sn: 'Mueller-Gross', ...over,
})

describe('judgeLink', () => {
  const none = new Set<string>()
  test('same address or same name', () => {
    expect(judgeLink(member(), [entry({ sn: 'Neu', mail: 'Erika@Example.org' })], none)).toEqual({ outcome: 'byMail', uuid: 'uuid-1' })
    expect(judgeLink(member(), [entry({ sn: 'Neu', mailAlias: ['x@club.example', 'erika@example.org'] })], none).outcome).toBe('byMail')
    expect(judgeLink(member(), [entry()], none)).toEqual({ outcome: 'byName', uuid: 'uuid-1' })
    expect(judgeLink(member({ endDate: null }), [entry()], none).outcome).toBe('byName')
  })
  const refused: Array<[string, Partial<Linked>, Array<Record<string, unknown>>, Set<string>]> = [
    ['entryMissing', {}, [], none],
    ['ambiguous', {}, [entry(), entry({ entryUUID: 'uuid-2' })], none],
    ['incomplete', {}, [entry({ entryUUID: undefined })], none],
    ['incomplete', {}, [entry({ createTimestamp: undefined })], none],
    ['createdAfterExit', {}, [entry({ createTimestamp: '20260501120000Z' })], none],
    ['uuidTaken', {}, [entry()], new Set(['uuid-1'])],
    ['otherPerson', {}, [entry({ givenName: 'Max' })], none],
    ['otherPerson', {}, [entry({ sn: 'Muster' })], none],
    ['otherPerson', { firstName: '-', lastName: '-' }, [entry({ givenName: '-', sn: '-' })], none],
  ]
  for (const [outcome, who, entries, taken] of refused) {
    test(`${outcome} is not stamped`, () => {
      const verdict = judgeLink(member(who), entries, taken)
      expect(verdict.outcome as string).toBe(outcome)
      expect(verdict.uuid).toBeUndefined()
    })
  }
})

describe.skipIf(!TEST_DB)('backfill in PostgreSQL (TEST_DATABASE_URL)', () => {
  let db: typeof import('../../db/index')['db']
  let schema: typeof import('../../db/schema')

  beforeAll(async () => {
    const { drizzle } = await import('drizzle-orm/postgres-js')
    const postgres = (await import('postgres')).default
    schema = await import('../../db/schema')
    db = drizzle(postgres(TEST_DB as string), { schema })
    restoreDb = (await import('../../db/db')).overrideDb(db)
    const orm = await import('drizzle-orm')
    await db.execute(orm.sql.raw('DROP SCHEMA public CASCADE; CREATE SCHEMA public'))
    const dir = new URL('../../db/migrations/', import.meta.url)
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
      for (const stmt of readFileSync(new URL(f, dir), 'utf8').split('--> statement-breakpoint')) await db.execute(orm.sql.raw(stmt))
    }
  })
  afterEach(async () => {
    directory = {}
    onSearch = async (): Promise<void> => undefined
    await db.delete(schema.members)
  })

  const add = async (ldapUid: string | null, over: Record<string, unknown> = {}): Promise<void> => {
    await db.insert(schema.members).values({
      firstName: 'Erika', lastName: 'Muster', membershipType: 'regular', membershipStartDate: '2024-01-01', paymentMethod: 'transfer', ldapUid, ...over,
    } as never)
  }
  const stored = async (): Promise<Record<string, string | null>> =>
    Object.fromEntries((await db.select().from(schema.members)).map((m) => [m.ldapUid ?? '-', m.ldapEntryUuid]))
  const person = (uuid: string, sn = 'Muster'): Array<Record<string, unknown>> => [entry({ entryUUID: uuid, sn })]

  test('report writes nothing, run stamps only what matches, a second run finds nothing to do', async () => {
    await add('match')
    await add('other')
    await add('gone')
    await add('done', { ldapEntryUuid: 'uuid-done' })
    await add(null)
    directory = { match: person('uuid-match'), other: person('uuid-other', 'Fremd'), done: person('uuid-new') }

    expect(await backfillEntryUuids(false)).toMatchObject({ withoutUuid: 3, stamped: 0, byName: 1, otherPerson: 1, entryMissing: 1 })
    expect((await stored())['match']).toBeNull()

    expect(await backfillEntryUuids(true)).toMatchObject({ withoutUuid: 3, stamped: 1, byName: 1 })
    expect(await stored()).toEqual({ match: 'uuid-match', other: null, gone: null, done: 'uuid-done', '-': null })

    expect(await backfillEntryUuids(true)).toMatchObject({ withoutUuid: 2, stamped: 0, byName: 0 })
  })

  test('a link changed during the run is left alone', async () => {
    await add('match')
    directory = { match: person('uuid-match') }
    onSearch = async (): Promise<void> => {
      await db.update(schema.members).set({ ldapUid: 'relinked' })
    }
    expect(await backfillEntryUuids(true)).toMatchObject({ byName: 1, stamped: 0 })
    expect(await stored()).toEqual({ relinked: null })
  })
})
