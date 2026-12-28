// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'

/** Deleting a user from the LDAP users area: group entries and the linked member */

const BOARD = 'cn=board,dc=example,dc=org'
const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  LDAP_BOARD_DN: BOARD,
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

const dnOf = (uid: string): string => `uid=${uid},ou=people,dc=example,dc=org`
let people: Set<string>
let group: string[]
let linked: Array<Record<string, unknown>>
let openCase: boolean
let lastId: number | undefined
const deletedMembers: number[] = []
const deleted: string[] = []

const fakeClient = {
  search: async (_dn: string, opts: { filter: string }): Promise<unknown> => {
    const member = /^\(memberUid=(.*)\)$/.exec(opts.filter)?.[1]
    if (member !== undefined) return { searchEntries: group.includes(member) ? [{ dn: BOARD }] : [] }
    const uid = /^\(uid=(.*)\)$/.exec(opts.filter)?.[1] as string
    if (uid === undefined) return { searchEntries: [{ dn: _dn, entryUUID: 'new-entry' }] }
    return { searchEntries: people.has(uid) ? [{ dn: dnOf(uid), uid, entryUUID: 'new-entry' }] : [] }
  },
  modify: async (_dn: string, change: { modification: { values: string[] } }): Promise<void> => {
    group = group.filter((u) => !change.modification.values.includes(u))
  },
  del: async (dn: string): Promise<void> => {
    deleted.push(dn)
    people.delete(/^uid=([^,]+),/.exec(dn)![1]!)
  },
}

const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => fakeClient as never,
  safeUnbind: async (): Promise<void> => undefined,
})

const { dunningCases, members } = await import('../../db/schema')
const rows = (t: unknown): unknown[] => (t === members ? linked : t === dunningCases && openCase ? [{ id: 1 }] : [])
// eq(members.id, x): deleteMember reads one record; its stamp is the `entry` of the row
const idOf = (cond: unknown): number | undefined =>
  (cond as { queryChunks?: Array<{ value?: unknown }> }).queryChunks?.find((c) => typeof c?.value === 'number')?.value as number | undefined
const query = (t: unknown, result: unknown[]): unknown => {
  const q = Promise.resolve(result) as Promise<unknown[]> & Record<string, unknown>
  q['where'] = (cond: unknown): unknown => {
    const id = t === members ? idOf(cond) : undefined
    if (id === undefined) return q
    lastId = id
    return query(undefined, (linked.filter((r) => r['id'] === id)).map((r) => ({ ...r, ldapEntryUuid: r['entry'] })))
  }
  q['limit'] = (): unknown => q
  return q
}
const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({
  select: () => ({ from: (t: unknown) => query(t, rows(t)) }),
  // Stands for the transaction of deleteMember; its statements are covered by the member tests
  transaction: async () => {
    deletedMembers.push(lastId!)
    linked = linked.filter((r) => r['id'] !== lastId)
    return 1
  },
})

const { deleteLdapUser, deleteLdapUsersBatch } = await import('../ldapUserService')

beforeEach(() => {
  people = new Set(['anna'])
  group = ['anna', 'boss']
  linked = []
  openCase = false
  deleted.length = 0
  deletedMembers.length = 0
})

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

describe('deleting an LDAP user', () => {
  test('leaves no group entry behind for the next account of that name', async () => {
    await deleteLdapUser(fakeClient as never, 'anna')
    expect(deleted).toEqual([dnOf('anna')])
    expect(group).toEqual(['boss'])
  })

  test('keeps the record of a predecessor of that name', async () => {
    linked = [{ id: 7, ldapUid: 'anna', entry: 'old-entry' }]
    await deleteLdapUser(fakeClient as never, 'anna')
    expect(deleted).toEqual([dnOf('anna')])
    expect(linked).toHaveLength(1)
  })

  test('takes only the record of this entry along when a predecessor has one too', async () => {
    linked = [
      { id: 7, ldapUid: 'anna', entry: 'old-entry' },
      { id: 8, ldapUid: 'anna', entry: 'new-entry' },
    ]
    await deleteLdapUser(fakeClient as never, 'anna')
    expect(deletedMembers).toEqual([8])
    expect(deleted).toEqual([dnOf('anna')])
  })

  test('a batch delete keeps the records of predecessors', async () => {
    people = new Set(['anna', 'ben'])
    linked = [
      { id: 7, ldapUid: 'anna', entry: 'old-entry' },
      { id: 9, ldapUid: 'ben', entry: 'old-entry' },
    ]
    const batch = await deleteLdapUsersBatch(fakeClient as never, ['anna', 'ben'])
    expect(batch.successful).toEqual(['anna', 'ben'])
    expect(deleted).toEqual([dnOf('anna'), dnOf('ben')])
    expect(deletedMembers).toEqual([])
  })

  test('takes the linked member along', async () => {
    linked = [{ id: 7, ldapUid: 'anna' }]
    await deleteLdapUser(fakeClient as never, 'anna')
    expect(deleted).toEqual([dnOf('anna')])
    expect(linked).toEqual([])
  })

  test('is refused while the linked member has an open dunning case', async () => {
    linked = [{ id: 7, ldapUid: 'anna' }]
    openCase = true
    await expect(deleteLdapUser(fakeClient as never, 'anna')).rejects.toMatchObject({ status: 409 })
    const batch = await deleteLdapUsersBatch(fakeClient as never, ['anna', 'nobody'])
    expect(batch.successful).toEqual([])
    expect(batch.failed.map((f) => f.uid)).toEqual(['anna', 'nobody'])
    expect(deleted).toEqual([])
    expect(group).toContain('anna')
  })
})
