// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, afterAll } from 'bun:test'
import { resetConfig } from '../../config'

/** runAccountLifecycle reads the directory: a reused uid is not the linked member */

const BOARD = 'cn=board,dc=example,dc=org'
const TEAM = 'cn=member,dc=example,dc=org'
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
  LDAP_MEMBER_GROUP_DN: TEAM,
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

const uuids: Record<string, string> = { same: 'uuid-same', reused: 'uuid-of-someone-else', old: 'uuid-old' }
const fakeClient = {
  search: async (dn: string, opts: { scope?: string; filter: string }): Promise<unknown> => {
    if (opts.filter === '(objectClass=*)') {
      return { searchEntries: [{ dn, memberUid: dn === TEAM ? Object.keys(uuids) : ['boss'] }] }
    }
    if (/memberuid=/i.test(opts.filter)) return { searchEntries: [] }
    const uid = /^\(uid=(.*)\)$/.exec(opts.filter)?.[1] as string
    return { searchEntries: uuids[uid] ? [{ dn: `uid=${uid},ou=people,dc=example,dc=org`, uid, entryUUID: uuids[uid] }] : [] }
  },
}

const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => fakeClient as never,
  safeUnbind: async (): Promise<void> => undefined,
})

const rows = [
  { ldapUid: 'same', endDate: '2026-01-31', entryUuid: 'uuid-same' },
  { ldapUid: 'reused', endDate: '2026-01-31', entryUuid: 'uuid-reused' },
  // linked before entryUUIDs were stored: locked as before
  { ldapUid: 'old', endDate: '2026-01-31', entryUuid: null },
]
const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({ select: () => ({ from: () => ({ where: async () => rows }) }) })

const { runAccountLifecycle } = await import('../accountLifecycle')

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

describe('runAccountLifecycle', () => {
  test('leaves a uid alone that is now another entry than the linked one', async () => {
    const result = await runAccountLifecycle({ mode: 'report', graceDays: 30, dormantMonths: 12 }, new Date('2026-12-01T12:00:00Z'))
    expect(result).toMatchObject({ exited: 3, toLock: 2, protectedAccounts: 1 })
  })
})
