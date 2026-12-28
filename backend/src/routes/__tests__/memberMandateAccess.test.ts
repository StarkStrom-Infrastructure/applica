// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, spyOn, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { Hono } from 'hono'
import { signToken } from '../../common/jwt'

/**
 * The SEPA mandate date is the board's to set or correct: a field leader
 * changing it gets 403, sending it back unchanged is fine, the board writes it.
 * LDAP, the database and the member service are stand-ins.
 */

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
  LDAP_MEMBER_GROUP_DN: 'cn=members,dc=example,dc=org',
  MEMBER_SELF_SERVICE: 'true',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  TRUST_PROXY: 'true',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()
const SECRET = process.env['JWT_SECRET'] as string

// Who is in which group; changed per test
const groups: Record<string, string[]> = {}
const groupOf = (dn: string): string[] => groups[dn] ?? []

const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => ({
    search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
      // A person lookup (ldapGuard): every uid exists below the people OU
      const person = /^\(uid=(.*)\)$/.exec(opts.filter)?.[1]
      if (person) {
        return { searchEntries: [{ dn: `uid=${person},ou=people,dc=example,dc=org`, uid: person, mail: `${person}@example.org`, cn: `Name of ${person}`, entryUUID: `uuid-${person}` }] }
      }
      const uid = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1] ?? ''
      return { searchEntries: groupOf(dn).includes(uid) ? [{ dn }] : [] }
    },
    unbind: async (): Promise<void> => undefined,
  }) as never,
  createLdapClient: async (): Promise<never> => {
    throw new Error('not in this test')
  },
  safeUnbind: async (): Promise<void> => undefined,
})


const memberService = await import('../../services/memberService')
const getById = spyOn(memberService, 'getMemberById')
const create = spyOn(memberService, 'createMember')
const update = spyOn(memberService, 'updateMember')

const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({ select: () => ({}), update: () => ({}), insert: () => ({ values: async (): Promise<void> => undefined }), query: {} })

const { members } = await import('../index')
const app = new Hono().basePath('/api')
app.route('/', members.app)

afterAll(() => {
  restoreLdap()
  restoreDb()
  getById.mockRestore()
  create.mockRestore()
  update.mockRestore()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const exp = (): number => Math.floor(Date.now() / 1000) + 600
const token = (uid: string): Promise<string> => signToken({ sub: uid, name: 'P', exp: exp() }, SECRET)

let address = 0
async function send(method: string, path: string, uid: string, body: unknown): Promise<Response> {
  address += 1
  return Promise.resolve(
    app.request(path, {
      method,
      headers: {
        'x-forwarded-for': `198.51.100.${address % 250}`,
        'content-type': 'application/json',
        authorization: `Bearer ${await token(uid)}`,
      },
      body: JSON.stringify(body),
    })
  )
}

const stored = { id: 1, ldapUid: null, paymentMethod: 'direct_debit', membershipStartDate: '2024-04-01', sepaMandateSignedOn: '2024-03-15', sepaMandateDateSource: 'board' }
const newMember = { firstName: 'Ada', lastName: 'Lovelace', membershipStartDate: '2024-04-01', paymentMethod: 'direct_debit' }

beforeEach(() => {
  for (const key of Object.keys(groups)) delete groups[key]
  groups['cn=leaders,dc=example,dc=org'] = ['lead', 'boss']
  groups['cn=board,dc=example,dc=org'] = ['boss']
  getById.mockReset().mockResolvedValue(stored as never)
  create.mockReset().mockResolvedValue({ id: 2, membershipNumber: '2', ldapUid: null } as never)
  update.mockReset().mockResolvedValue({ id: 1, ldapUid: null } as never)
})

describe('SEPA mandate date access', () => {
  test('PUT: a field leader changing the date gets 403', async () => {
    const res = await send('PUT', '/api/members/1', 'lead', { sepaMandateSignedOn: '2024-01-02' })
    expect(res.status).toBe(403)
    expect(update).not.toHaveBeenCalled()
  })

  test('POST: a field leader setting a date gets 403', async () => {
    const res = await send('POST', '/api/members', 'lead', { ...newMember, sepaMandateSignedOn: '2024-01-02' })
    expect(res.status).toBe(403)
    expect(create).not.toHaveBeenCalled()
  })

  test('PUT: a field leader sending the unchanged date is fine', async () => {
    const res = await send('PUT', '/api/members/1', 'lead', { sepaMandateSignedOn: '2024-03-15' })
    expect(res.status).toBe(200)
    expect(update).toHaveBeenCalledTimes(1)
  })

  test('PUT: the board may change the date', async () => {
    const res = await send('PUT', '/api/members/1', 'boss', { sepaMandateSignedOn: '2024-01-02' })
    expect(res.status).toBe(200)
    expect((update.mock.calls[0]?.[1] as { sepaMandateSignedOn?: string }).sepaMandateSignedOn).toBe('2024-01-02')
  })

  test('POST: the board may set the date', async () => {
    const res = await send('POST', '/api/members', 'boss', { ...newMember, sepaMandateSignedOn: '2024-01-02' })
    expect(res.status).toBe(201)
    expect((create.mock.calls[0]?.[0] as { sepaMandateSignedOn?: string }).sepaMandateSignedOn).toBe('2024-01-02')
  })
})
