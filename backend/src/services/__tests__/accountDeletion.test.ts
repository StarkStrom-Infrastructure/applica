// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { NoSuchObjectError } from 'ldapts'
import { resetConfig } from '../../config'

/** Deleting LDAP accounts of former members. LDAP, database and authentik are in-memory stand-ins; all data is made up. */

const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  LDAP_BOARD_DN: 'cn=board,dc=example,dc=org',
  LDAP_MEMBER_GROUP_DN: 'cn=Mitglied,dc=example,dc=org',
  LDAP_MEMBER_GROUP_KEEP_UIDS: 'svcacct',
  AUTHENTIK_URL: 'https://idp.example.org',
  AUTHENTIK_TOKEN: 'not-a-real-token',
  ORG_MAIL_DOMAIN: 'club.example',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

const MEMBER_DN = 'cn=Mitglied,dc=example,dc=org'
const BOARD_DN = 'cn=board,dc=example,dc=org'
const TEAM_DN = 'cn=team,dc=example,dc=org'
const personDn = (uid: string): string => `uid=${uid},ou=people,dc=example,dc=org`

let groups: Record<string, string[]> = {}
let people: Record<string, { created: string; uuid: string; mail?: string; mailAlias?: string[]; mailEnabled?: string }> = {}
let writes: string[] = []
let ldapDown: 'search' | 'del' | null = null
/** uid whose delete fails; `applied` removes the entry and still answers with an error */
let delFails: { uids: string[]; applied: boolean } | null = null
let readOnlyGroup: string | null = null
let onDel: (uid: string) => void = () => undefined
let events: string[] = []

const fakeClient = {
  search: async (dn: string, opts: { filter: string; scope?: string; attributes?: string[] }): Promise<unknown> => {
    if (ldapDown === 'search') throw new Error('LDAP down')
    const inGroups = /^\(memberUid=(.*)\)$/.exec(opts.filter)?.[1]
    if (inGroups !== undefined) {
      return { searchEntries: Object.entries(groups).filter(([, uids]) => uids.includes(inGroups)).map(([g]) => ({ dn: g })) }
    }
    const member = /\(memberuid=(.*)\)/.exec(opts.filter)?.[1]
    if (member !== undefined) return { searchEntries: (groups[dn] ?? []).includes(member) ? [{ dn }] : [] }
    if (opts.attributes?.includes('1.1')) {
      const uid = /^uid=([^,]+),/.exec(dn)?.[1] as string
      if (!people[uid]) throw new NoSuchObjectError('gone')
      return { searchEntries: [{ dn }] }
    }
    if (opts.attributes?.includes('mailEnabled') && opts.scope === 'base') {
      const uid = /^uid=([^,]+),/.exec(dn)?.[1] as string
      return { searchEntries: [{ dn, mail: people[uid]?.mail, mailAlias: people[uid]?.mailAlias, mailEnabled: people[uid]?.mailEnabled }] }
    }
    if (opts.attributes?.includes('createTimestamp')) {
      const uid = /^uid=([^,]+),/.exec(dn)?.[1] as string
      return { searchEntries: [{ dn, entryUUID: people[uid]?.uuid, createTimestamp: people[uid]?.created, mail: people[uid]?.mail }] }
    }
    if (opts.scope === 'base') return { searchEntries: [{ dn, memberUid: groups[dn] ?? [] }] }
    const uid = /^\(uid=(.*)\)$/.exec(opts.filter)?.[1] as string
    return { searchEntries: people[uid] ? [{ dn: personDn(uid), uid, objectClass: ['inetOrgPerson'] }] : [] }
  },
  modify: async (dn: string, change: { modification: { values: string[] } }): Promise<void> => {
    if (dn === readOnlyGroup) throw new Error('insufficient access')
    events.push('modify')
    writes.push(`modify ${dn}`)
    groups[dn] = (groups[dn] ?? []).filter((u) => !change.modification.values.includes(u))
  },
  del: async (dn: string): Promise<void> => {
    if (ldapDown === 'del') throw new Error('LDAP down')
    const uid = /^uid=([^,]+),/.exec(dn)?.[1] as string
    onDel(uid)
    if (delFails?.uids.includes(uid)) {
      if (delFails.applied) delete people[uid]
      throw new Error('LDAP timeout')
    }
    events.push('del')
    writes.push(`del ${dn}`)
    delete people[uid]
  },
  unbind: async (): Promise<void> => undefined,
}

const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => fakeClient as never,
  createLdapClient: async (): Promise<never> => {
    throw new Error('not in this test')
  },
  safeUnbind: async (): Promise<void> => undefined,
})

type Member = {
  id: number
  ldapUid: string | null
  startDate: string
  endDate: string | null
  entryUuid: string | null
  emailUniversity: string | null
  emailPrivate: string | null
}

const { auditLog, dunningCases, membershipApplications, members } = await import('../../db/schema')
let memberRows: Member[] = []
let applications: Array<Record<string, unknown>> = []
let dunning: Array<{ memberId: number }> = []
let locks: Array<{ id: number; createdAt: Date; action: string; details: Record<string, unknown> }> = []
let audits: Array<Record<string, unknown>> = []
let cleared: number[] = []
let auditReadFails = false

/** eq(table.id, x): the numeric parameter of the condition */
function paramOf(cond: unknown): number {
  const chunks = (cond as { queryChunks: Array<{ value?: unknown }> }).queryChunks
  return chunks.find((c) => typeof c?.value === 'number')?.value as number
}

function table(t: unknown): unknown[] {
  if (t === auditLog) {
    if (auditReadFails) throw new Error('audit log not readable')
    return [...locks, ...audits]
  }
  return t === members ? memberRows.map((r) => ({ ...r })) : t === membershipApplications ? applications : t === dunningCases ? dunning : []
}

const select = () => ({
  from: (t: unknown) => ({
    where: (cond: unknown) => {
      const all = (): unknown[] => table(t)
      return {
        then: (ok: (r: unknown[]) => unknown, no?: (e: unknown) => unknown) => Promise.resolve().then(all).then(ok, no),
        for: async (): Promise<unknown[]> => memberRows.filter((r) => r.id === paramOf(cond)).map((r) => ({ ...r })),
      }
    },
    then: (ok: (r: unknown[]) => unknown, no?: (e: unknown) => unknown) => Promise.resolve().then(() => table(t)).then(ok, no),
  }),
})

function makeDb(): Record<string, unknown> {
  return {
    select,
    transaction: async (fn: (t: unknown) => Promise<unknown>): Promise<unknown> => {
      const clears: number[] = []
      const records: Array<Record<string, unknown>> = []
      let selected = 0
      const result = await fn({
        execute: async (): Promise<unknown[]> => [],
        select: () => ({
          from: (t: unknown) => ({
            where: (cond: unknown) => {
              const inner = select().from(t).where(cond)
              return {
                then: inner.then,
                for: async () => {
                  selected = paramOf(cond)
                  return inner.for()
                },
              }
            },
            then: select().from(t).then,
          }),
        }),
        update: () => ({
          set: (values: Record<string, unknown>) => ({
            where: async (): Promise<void> => {
              expect(Object.keys(values).sort()).toEqual(['ldapUid', 'updatedAt'])
              clears.push(selected)
            },
          }),
        }),
        insert: () => ({
          values: async (v: Record<string, unknown>): Promise<void> => {
            events.push('audit')
            records.push(v)
          },
        }),
      })
      // a throw above leaves everything untouched: rollback
      audits.push(...records)
      for (const id of clears) {
        cleared.push(id)
        const row = memberRows.find((r) => r.id === id)
        if (row) row.ldapUid = null
      }
      return result
    },
  }
}

const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb(makeDb())

const { runAccountDeletion } = await import('../accountDeletion')

let authentik: Record<string, { is_active: boolean; is_superuser?: boolean }> = {}
let authentikDown = false
const patched: string[] = []
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL, init?: RequestInit) => {
  if (authentikDown) return new Response('', { status: 502 })
  const u = new URL(String(url))
  if (init?.method === 'PATCH') {
    patched.push(`${u.pathname} ${String(init.body)}`)
    return new Response('{}')
  }
  const name = u.searchParams.get('username') as string
  const user = authentik[name]
  return new Response(JSON.stringify({ results: user ? [{ pk: 7, username: name, ...user }] : [] }))
}) as never)

afterAll(() => {
  fetchSpy.mockRestore()
  restoreLdap()
  restoreDb()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const NOW = new Date('2026-12-01T12:00:00Z')
const LOCKED = new Date('2026-03-15T12:00:00Z')

const member = (id: number, uid: string, over: Partial<Member> = {}): Member => ({
  id,
  ldapUid: uid,
  startDate: '2022-01-01',
  endDate: '2026-01-31',
  entryUuid: `uuid-${uid}`,
  emailUniversity: null,
  emailPrivate: `${uid}@example.org`,
  ...over,
})

/** A former member that meets every condition */
function former(id: number, uid: string, over: Partial<Member> = {}): void {
  memberRows.push(member(id, uid, over))
  people[uid] = { created: '20220101120000Z', uuid: `uuid-${uid}` }
  groups[TEAM_DN] = [...(groups[TEAM_DN] ?? []), uid]
  locks.push({ id, createdAt: LOCKED, action: 'ACCOUNT_LIFECYCLE_LOCKED', details: { ldapUid: uid } })
  authentik[uid] = { is_active: false }
}

beforeEach(() => {
  groups = { [MEMBER_DN]: ['active'], [BOARD_DN]: ['boss'], 'cn=leaders,dc=example,dc=org': ['lead'] }
  people = {}
  memberRows = []
  applications = []
  dunning = []
  locks = []
  audits = []
  cleared = []
  writes = []
  patched.length = 0
  authentik = {}
  authentikDown = false
  ldapDown = null
  delFails = null
  readOnlyGroup = null
  onDel = () => undefined
  events = []
  auditReadFails = false
})

const config = { mode: 'enforce' as const, afterDays: 180, minLockedDays: 30, maxPerRun: 5 }
const run = (over: Partial<Parameters<typeof runAccountDeletion>[0]> = {}) => runAccountDeletion({ ...config, ...over }, NOW)

describe('runAccountDeletion', () => {
  test('off does nothing', async () => {
    former(1, 'gone')
    expect(await run({ mode: 'off' })).toBeNull()
    expect(writes).toEqual([])
  })

  test('deletes the entry and its group entries, keeps the record, clears only the uid', async () => {
    former(1, 'gone')
    const result = await run()
    expect(result).toMatchObject({ exited: 1, eligible: 1, deleted: 1, deferred: 0, failed: 0, authentikFailed: 0 })
    expect(writes).toEqual([`modify ${TEAM_DN}`, `del ${personDn('gone')}`])
    expect(cleared).toEqual([1])
    expect(memberRows).toHaveLength(1)
    expect(memberRows[0]?.ldapUid).toBeNull()
    expect(patched).toEqual(['/api/v3/core/users/7/ {"is_active":false}'])
    const audit = audits.find((a) => a['action'] === 'ACCOUNT_LIFECYCLE_DELETED')
    expect(audit?.['targetIds']).toEqual([1])
    expect(JSON.stringify(audit)).not.toContain('gone')
  })

  test('report writes nothing, and assumes a window while none is configured', async () => {
    former(1, 'gone')
    const result = await run({ mode: 'report', afterDays: null })
    expect(result).toMatchObject({ windowDays: 180, eligible: 1, deleted: 0 })
    expect(writes).toEqual([])
    expect(cleared).toEqual([])
    expect(patched).toEqual([])
    expect(audits).toEqual([])
  })

  test('hands the eligible accounts to the caller, without writing', async () => {
    former(1, 'gone')
    former(2, 'back', { endDate: '2026-11-30' })
    const listed: unknown[] = []
    await runAccountDeletion({ ...config, mode: 'report' }, NOW, (accounts) => listed.push(...accounts))
    expect(listed).toEqual([{ uid: 'gone', endDate: '2026-01-31' }])
    expect(writes).toEqual([])
  })

  test('enforce without a window is refused', async () => {
    former(1, 'gone')
    await expect(run({ afterDays: null })).rejects.toThrow()
    expect(writes).toEqual([])
  })

  const kept: Array<[string, string, () => void]> = [
    ['no end date', 'exited', () => former(1, 'x', { endDate: null })],
    ['end date before the start date', 'unclear', () => former(1, 'x', { startDate: '2026-06-01' })],
    ['window still open', 'windowOpen', () => former(1, 'x', { endDate: '2026-09-30' })],
    ['rejoined with a new record', 'rejoined', () => {
      former(1, 'x')
      memberRows.push(member(2, 'x2', { ldapUid: null, endDate: null, emailPrivate: 'X@example.org' }))
    }],
    ['the account carries the address of a running membership', 'rejoined', () => {
      former(1, 'x')
      people['x']!.mail = 'New@example.org'
      memberRows.push(member(2, 'x2', { ldapUid: null, endDate: null, emailPrivate: 'new@example.org' }))
    }],
    ['open application', 'rejoined', () => {
      former(1, 'x')
      applications.push({ emailPrivate: 'x@example.org', emailUniversity: null })
    }],
    ['open dunning case', 'openDunning', () => {
      former(1, 'x')
      dunning.push({ memberId: 1 })
    }],
    ['board', 'protectedAccount', () => former(1, 'boss')],
    ['keep list', 'protectedAccount', () => former(1, 'svcacct')],
    ['authentik superuser', 'protectedAccount', () => {
      former(1, 'x')
      authentik['x'] = { is_active: false, is_superuser: true }
    }],
    ['no LDAP entry', 'entryMissing', () => {
      former(1, 'x')
      delete people['x']
    }],
    ['entry younger than the exit', 'reusedUid', () => {
      former(1, 'x')
      people['x']!.created = '20260601000000Z'
    }],
    ['another entry than the linked one', 'reusedUid', () => {
      former(1, 'x')
      people['x']!.uuid = 'someone-else'
    }],
    ['unreadable createTimestamp', 'unclear', () => {
      former(1, 'x')
      people['x']!.created = ''
    }],
    ['never locked', 'notLockedByLifecycle', () => {
      former(1, 'x')
      locks = []
    }],
    ['unlocked again', 'notLockedByLifecycle', () => {
      former(1, 'x')
      locks.push({ id: 9, createdAt: new Date('2026-04-01T00:00:00Z'), action: 'ACCOUNT_LIFECYCLE_UNLOCKED', details: { ldapUid: 'x' } })
    }],
    ['lock of an earlier membership', 'notLockedByLifecycle', () => {
      former(1, 'x')
      locks[0]!.createdAt = new Date('2025-05-01T00:00:00Z')
    }],
    ['lock too young', 'lockTooYoung', () => {
      former(1, 'x')
      locks[0]!.createdAt = new Date('2026-11-20T00:00:00Z')
    }],
    ['back in the member group', 'stillInMemberGroup', () => {
      former(1, 'x')
      groups[MEMBER_DN]!.push('x')
    }],
    ['authentik active', 'authentikActive', () => {
      former(1, 'x')
      authentik['x'] = { is_active: true }
    }],
    ['no authentik user', 'authentikMissing', () => {
      former(1, 'x')
      delete authentik['x']
    }],
    ['no stored entryUUID', 'unclear', () => former(1, 'x', { entryUuid: null })],
    ['entry without entryUUID', 'unclear', () => {
      former(1, 'x')
      people['x']!.uuid = ''
    }],
    ['running membership under the same uid in another case', 'rejoined', () => {
      former(1, 'x')
      memberRows.push(member(2, 'X', { endDate: null, emailPrivate: 'other@example.org' }))
    }],
    ['authentik unreachable', 'authentikUnknown', () => {
      former(1, 'x')
      authentikDown = true
    }],
  ]

  test.each(kept)('keeps the account: %s', async (_name, reason, arrange) => {
    arrange()
    const result = await run()
    expect(result?.[reason as 'exited']).toBe(reason === 'exited' ? 0 : 1)
    expect(result?.deleted).toBe(0)
    expect(writes).toEqual([])
    expect(cleared).toEqual([])
  })

  const mailboxes: Array<[string, () => void]> = [
    ['mail flag', () => void (people['x']!.mailEnabled = 'TRUE')],
    ['address in the club domain', () => void (people['x']!.mail = 'x.y@Club.example')],
    ['alias in the club domain', () => void (people['x']!.mailAlias = ['old@example.org', 'x@club.example'])],
  ]

  describe.each(mailboxes)('a mailbox account (%s)', (_name, arrange) => {
    test.each(['report', 'enforce'] as const)('is counted on its own and left alone in %s mode', async (mode) => {
      former(1, 'x')
      arrange()
      former(2, 'plain')
      const result = await run({ mode })
      expect(result).toMatchObject({ exited: 2, eligible: 1, mailboxAccount: 1, deleted: mode === 'enforce' ? 1 : 0 })
      expect(writes.filter((w) => w.includes('uid=x,'))).toEqual([])
      expect(groups[TEAM_DN]).toContain('x')
      expect(people['x']).toBeDefined()
      expect(memberRows[0]?.ldapUid).toBe('x')
    })

    test('is not touched when off', async () => {
      former(1, 'x')
      arrange()
      expect(await run({ mode: 'off' })).toBeNull()
      expect(writes).toEqual([])
    })
  })

  test('an account that gets a mailbox during the run is kept', async () => {
    former(1, 'a')
    former(2, 'b')
    onDel = () => {
      people['b']!.mailEnabled = 'TRUE'
    }
    expect(await run()).toMatchObject({ eligible: 2, deleted: 1 })
    expect(people['b']).toBeDefined()
  })

  test('at most maxPerRun, the rest is deferred', async () => {
    for (let i = 1; i <= 4; i++) former(i, `gone${i}`)
    const result = await run({ maxPerRun: 2 })
    expect(result).toMatchObject({ eligible: 4, deleted: 2, deferred: 2 })
    expect(cleared).toEqual([1, 2])
  })

  test('an LDAP error while assessing ends the run before any write', async () => {
    former(1, 'gone')
    ldapDown = 'search'
    await expect(run()).rejects.toThrow('LDAP down')
    expect(writes).toEqual([])
    expect(cleared).toEqual([])
  })

  test('a failing account keeps its link and does not stop the others', async () => {
    former(1, 'gone1')
    former(2, 'gone2')
    delFails = { uids: ['gone1'], applied: false }
    expect(await run()).toMatchObject({ deleted: 1, failed: 1, deferred: 0 })
    expect(cleared).toEqual([2])
    expect(audits.map((a) => a['targetIds'])).toEqual([[2]])
  })

  test('a run gives up after three failed accounts', async () => {
    for (let i = 1; i <= 5; i++) former(i, `gone${i}`)
    ldapDown = 'del'
    expect(await run()).toMatchObject({ deleted: 0, failed: 3, deferred: 2 })
    expect(cleared).toEqual([])
    expect(audits).toEqual([])
  })

  test('the latest lock counts, not the first one', async () => {
    former(1, 'gone')
    locks.push({ id: 50, createdAt: new Date('2026-11-30T12:00:00Z'), action: 'ACCOUNT_LIFECYCLE_LOCKED', details: { ldapUid: 'gone' } })
    expect(await run()).toMatchObject({ lockTooYoung: 1, deleted: 0 })
    expect(writes).toEqual([])
  })

  test('the limit holds over 24 hours, across runs', async () => {
    for (let i = 1; i <= 5; i++) former(i, `gone${i}`)
    expect(await run({ maxPerRun: 2 })).toMatchObject({ deleted: 2, deferred: 3 })
    expect(await run({ maxPerRun: 2 })).toMatchObject({ deleted: 0, deferred: 3, failed: 0 })
    const nextDay = new Date(NOW.getTime() + 24 * 60 * 60 * 1000 + 1000)
    expect(await runAccountDeletion({ ...config, maxPerRun: 2 }, nextDay)).toMatchObject({ deleted: 2, deferred: 1 })
  })

  test('an unreadable audit log deletes nothing', async () => {
    former(1, 'gone')
    auditReadFails = true
    await expect(run()).rejects.toThrow('audit log not readable')
    expect(writes).toEqual([])
  })

  test('an audit log that fails before the delete deletes nothing', async () => {
    former(1, 'gone')
    former(2, 'gone2')
    onDel = () => {
      auditReadFails = true
    }
    expect(await run()).toMatchObject({ deleted: 1, failed: 1 })
    expect(cleared).toEqual([1])
  })

  test('what changes during the run is seen before each deletion', async () => {
    former(1, 'a')
    former(2, 'b')
    former(3, 'c')
    former(4, 'd')
    former(5, 'e')
    former(6, 'f')
    onDel = (uid) => {
      if (uid !== 'a') return
      applications.push({ emailPrivate: 'b@example.org', emailUniversity: null })
      dunning.push({ memberId: 3 })
      memberRows[3]!.startDate = '2026-11-01'
      groups[BOARD_DN]!.push('e')
      locks.push({ id: 90, createdAt: NOW, action: 'ACCOUNT_LIFECYCLE_UNLOCKED', details: { ldapUid: 'f' } })
    }
    expect(await run({ maxPerRun: 10 })).toMatchObject({ eligible: 6, deleted: 1, failed: 0 })
    expect(cleared).toEqual([1])
  })

  test('the audit entry is written before LDAP is changed', async () => {
    former(1, 'gone')
    await run()
    expect(events).toEqual(['audit', 'modify', 'del'])
  })

  test('a delete that was applied but answered with an error is finished', async () => {
    former(1, 'gone')
    delFails = { uids: ['gone'], applied: true }
    expect(await run()).toMatchObject({ deleted: 1, failed: 0 })
    expect(cleared).toEqual([1])
    expect(audits).toHaveLength(1)
  })

  test('a group that cannot be written fails only its accounts', async () => {
    former(1, 'x')
    former(2, 'y')
    groups['cn=ro,dc=example,dc=org'] = ['x']
    readOnlyGroup = 'cn=ro,dc=example,dc=org'
    expect(await run()).toMatchObject({ deleted: 1, failed: 1 })
    expect(cleared).toEqual([2])
  })

  test.each([BOARD_DN, 'cn=leaders,dc=example,dc=org'])('an empty %s ends the run', async (dn) => {
    former(1, 'gone')
    groups[dn] = []
    await expect(run()).rejects.toThrow('board or leader group')
    expect(writes).toEqual([])
  })

  test('enforce without a board group is refused', async () => {
    former(1, 'gone')
    const board = process.env['LDAP_BOARD_DN']
    delete process.env['LDAP_BOARD_DN']
    resetConfig()
    try {
      await expect(run()).rejects.toThrow()
      expect(writes).toEqual([])
    } finally {
      process.env['LDAP_BOARD_DN'] = board
      resetConfig()
    }
  })

  test('an empty member group ends the run', async () => {
    former(1, 'gone')
    groups[MEMBER_DN] = []
    await expect(run()).rejects.toThrow()
    expect(writes).toEqual([])
  })
})
