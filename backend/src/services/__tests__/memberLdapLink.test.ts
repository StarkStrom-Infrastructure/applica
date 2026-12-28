// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'

/** memberService and the directory: which uid is free, and only the linked entry is written */

const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

let people: Record<string, string>
let grouped: string[]
let groupedByDn: string[]
let row: Record<string, unknown>
let linkedRows: unknown[]
const writes: string[] = []

const fakeClient = {
  search: async (_dn: string, opts: { filter?: string }): Promise<unknown> => {
    const member = /^\(memberUid=(.*)\)$/.exec(opts.filter ?? '')?.[1]
    if (member !== undefined) return { searchEntries: grouped.includes(member) ? [{ dn: 'cn=board,dc=example,dc=org' }] : [] }
    const listed = /^\(\|\(member=uid=([^,]+),/.exec(opts.filter ?? '')?.[1]
    if (listed !== undefined) return { searchEntries: groupedByDn.includes(listed) ? [{ dn: 'cn=team,dc=example,dc=org' }] : [] }
    const uid = /^\(uid=(.*)\)$/.exec(opts.filter ?? '')?.[1]
    if (uid === undefined) return { searchEntries: [] }
    return { searchEntries: people[uid] ? [{ dn: `uid=${uid},ou=people,dc=example,dc=org`, uid, entryUUID: people[uid] }] : [] }
  },
  add: async (dn: string): Promise<void> => void writes.push(`add ${dn}`),
  modify: async (dn: string): Promise<void> => void writes.push(`modify ${dn}`),
  del: async (dn: string): Promise<void> => void writes.push(`del ${dn}`),
  exop: async (): Promise<void> => undefined,
}

const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => fakeClient as never,
  safeUnbind: async (): Promise<void> => undefined,
})

const { dunningCases, members } = await import('../../db/schema')
/** `select()` with no columns reads the member row, `select({ id })` looks for a link */
const query = (result: () => unknown[]): unknown => {
  const q: Record<string, unknown> = { then: (ok: (r: unknown[]) => unknown) => Promise.resolve(result()).then(ok) }
  for (const m of ['where', 'limit', 'orderBy', 'returning', 'set', 'values']) q[m] = (): unknown => q
  return q
}
const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({
  select: (columns?: Record<string, unknown>) => ({
    from: (t: unknown) => {
      if (t === dunningCases) return query(() => [])
      if (t === members && columns && 'membershipNumber' in columns) return query(() => [])
      return query(() => (columns ? linkedRows : [row]))
    },
  }),
  insert: () => query(() => [row]),
  update: () => query(() => [row]),
  transaction: async (): Promise<number> => 1,
})

const { createAndLinkLdapUserForMember, createMember, deleteMember, updateMember } = await import('../memberService')

beforeEach(() => {
  people = {}
  grouped = []
  groupedByDn = []
  linkedRows = []
  writes.length = 0
  row = { id: 1, firstName: 'Anna', lastName: 'Schmidt', ldapUid: null, ldapEntryUuid: null, membershipNumber: '1', paymentMethod: 'transfer' }
})

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const added = (): string[] => writes.filter((w) => w.startsWith('add '))

describe('username of a new account', () => {
  test('skips a name that a group still lists', async () => {
    grouped = ['aschmidt']
    await createAndLinkLdapUserForMember(1).catch(() => undefined)
    expect(added()).toEqual(['add uid=aschmidt1,ou=people,dc=example,dc=org'])
  })

  test('skips a name that a group still lists by DN', async () => {
    groupedByDn = ['aschmidt', 'aschmidt1']
    await createAndLinkLdapUserForMember(1).catch(() => undefined)
    expect(added()).toEqual(['add uid=aschmidt2,ou=people,dc=example,dc=org'])
  })

  test('a chosen existing account means no second one', async () => {
    people = { chosen: 'uuid-chosen' }
    row['ldapUid'] = 'chosen'
    const member = await createMember({ firstName: 'Anna', lastName: 'Schmidt', ldapUid: 'chosen', membershipNumber: '1' } as never)
    expect(added()).toEqual([])
    expect(member.ldapUid).toBe('chosen')
  })
})

describe('writes into the linked account', () => {
  beforeEach(() => {
    people = { aschmidt: 'uuid-of-someone-else', other: 'uuid-other' }
    Object.assign(row, { ldapUid: 'aschmidt', ldapEntryUuid: 'uuid-old' })
  })

  test('a deleted member leaves the entry of someone else alone', async () => {
    await deleteMember(1)
    expect(writes).toEqual([])
  })

  test('an edited member is not synced into the entry of someone else', async () => {
    await updateMember(1, { lastName: 'Neu' })
    expect(writes).toEqual([])
  })

  test('moving the link does not write the new data into the old account', async () => {
    row['ldapEntryUuid'] = 'uuid-of-someone-else'
    await updateMember(1, { lastName: 'Neu', ldapUid: 'other' })
    expect(writes).toEqual([])
  })
})
