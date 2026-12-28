// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { Change } from 'ldapts'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { resetConfig } from '../../config'
import { signToken } from '../../common/jwt'

/**
 * The LDAP mail follows a member save only when that save changes the address:
 * the edit form sends every field back. LDAP and the database are stand-ins.
 */

const BASE = 'dc=example,dc=org'
const PEOPLE = `ou=people,${BASE}`
const LEADERS = `cn=leaders,${BASE}`
const BOARD = `cn=board,${BASE}`

const ENV = {
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: BASE,
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: LEADERS,
  LDAP_BOARD_DN: BOARD,
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
}
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]))
Object.assign(process.env, ENV)
resetConfig()

const DN = `uid=chair,${PEOPLE}`
const groups: Record<string, string[]> = { [LEADERS]: ['leader'], [BOARD]: ['chair', 'board'] }
let entry: Record<string, string | string[]> = {}

const client = {
  search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
    const member = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1]
    if (member !== undefined) return { searchEntries: (groups[dn] ?? []).includes(member) ? [{ dn }] : [] }
    return { searchEntries: opts.filter === '(uid=chair)' || dn === DN ? [{ dn: DN, ...entry }] : [] }
  },
  modify: async (_dn: string, changes: Change | Change[]): Promise<void> => {
    for (const c of [changes].flat()) entry[c.modification.type] = c.modification.values as string[]
  },
  unbind: async (): Promise<void> => undefined,
}

const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => client as never,
  safeUnbind: async (): Promise<void> => undefined,
})

let row: Record<string, unknown> = {}
function chain(): unknown {
  const query: Record<string, unknown> = {}
  for (const method of ['from', 'limit', 'orderBy', 'returning', 'where', '$dynamic', 'values']) {
    query[method] = (): unknown => query
  }
  query['set'] = (values: Record<string, unknown>): unknown => {
    row = { ...row, ...values }
    return query
  }
  query['then'] = (resolve: (rows: unknown[]) => unknown, reject: (err: unknown) => unknown): Promise<unknown> =>
    Promise.resolve([row]).then(resolve, reject)
  return query
}
const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({ select: chain, update: chain, insert: chain, delete: chain, query: {} })

const { members } = await import('../index')
const app = new Hono().basePath('/api')
app.route('/', members.app)
app.onError((err, c) => (err instanceof HTTPException ? c.json({ message: err.message }, err.status) : c.json({ message: 'error' }, 500)))

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  resetConfig()
})

const save = async (operator: string, body: Record<string, unknown>): Promise<Response> => {
  const token = await signToken({ sub: operator, exp: Math.floor(Date.now() / 1000) + 60 }, ENV.JWT_SECRET)
  return app.request('/api/members/1', {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** What the edit form sends: the stored addresses, plus the edited field */
const form = (edit: Record<string, unknown>): Record<string, unknown> => ({
  emailUniversity: row['emailUniversity'],
  emailPrivate: row['emailPrivate'],
  ...edit,
})

const mail = (): string => [entry['mail']].flat()[0] as string

beforeEach(() => {
  entry = { uid: 'chair', mail: 'chair@example.org', givenName: 'G', sn: 'S', cn: 'G S' }
  row = { id: 1, ldapUid: 'chair', ldapEntryUuid: null, emailPrivate: 'chair@example.org', emailUniversity: null, notes: null, paymentMethod: 'transfer' }
})

describe('LDAP mail on a member save', () => {
  test.each(['emailPrivate', 'emailUniversity'])('a later board save does not take over %s changed by a field leader', async (field) => {
    expect((await save('leader', form({ [field]: 'other@example.net' }))).status).toBe(200)
    expect(mail()).toBe('chair@example.org')

    expect((await save('board', form({ notes: 'unrelated' }))).status).toBe(200)
    expect(mail()).toBe('chair@example.org')
  })

  test('the board changing the address writes it', async () => {
    expect((await save('board', form({ emailPrivate: 'new@example.org' }))).status).toBe(200)
    expect(mail()).toBe('new@example.org')
  })

  test('clearing the university address does not push the other stored one', async () => {
    row = { ...row, emailPrivate: 'other@example.net', emailUniversity: 'chair@uni.example.org' }
    expect((await save('board', form({ emailUniversity: null }))).status).toBe(200)
    expect(mail()).toBe('chair@example.org')
  })
})
