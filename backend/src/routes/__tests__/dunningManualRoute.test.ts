// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { Hono } from 'hono'
import { signToken } from '../../common/jwt'

/**
 * Recording, correcting and deleting manual dunning cases is board only (no
 * token 401, member and field leader 403), and bad input is refused before
 * anything is written. LDAP and the database are stand-ins.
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

const groups: Record<string, string[]> = {}
const fakeClient = {
  search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
    const member = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1]
    if (member !== undefined) return { searchEntries: (groups[dn] ?? []).includes(member) ? [{ dn }] : [] }
    return { searchEntries: [] }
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

const writes: string[] = []
const empty = (): unknown => {
  const query: Record<string, unknown> = {}
  for (const method of ['from', 'limit', 'orderBy', 'set', 'returning', 'where', 'values', 'for']) query[method] = (): unknown => query
  query['then'] = (resolve: (rows: unknown[]) => unknown): Promise<unknown> => Promise.resolve([]).then(resolve)
  return query
}
const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({
  select: empty,
  update: (): unknown => (writes.push('update'), empty()),
  insert: (): unknown => (writes.push('insert'), empty()),
  delete: (): unknown => (writes.push('delete'), empty()),
  transaction: (): Promise<never> => (writes.push('transaction'), Promise.reject(new Error('stop'))),
  query: {},
})

const { dunning } = await import('../index')
const app = new Hono().basePath('/api')
app.route('/', dunning.app)

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const token = (uid: string): Promise<string> =>
  signToken({ sub: uid, name: 'P', exp: Math.floor(Date.now() / 1000) + 600 }, SECRET)

let address = 0
async function call(method: string, path: string, who: string, body?: unknown): Promise<Response> {
  address += 1
  return Promise.resolve(
    app.request(path, {
      method,
      headers: {
        'x-forwarded-for': `203.0.113.${address % 250}`,
        'content-type': 'application/json',
        authorization: `Bearer ${await token(who)}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  )
}

const input = {
  semesters: ['WS 2025/26'],
  amountCents: 1500,
  stage: 1,
  firstSentOn: '2026-01-10',
  firstDueDate: '2026-01-24',
  channel: 'email',
}

beforeEach(() => {
  for (const key of Object.keys(groups)) delete groups[key]
  groups['cn=leaders,dc=example,dc=org'] = ['lead', 'boss']
  groups['cn=board,dc=example,dc=org'] = ['boss']
  groups['cn=members,dc=example,dc=org'] = ['anna']
  writes.length = 0
})

const ROUTES: [string, string, unknown?][] = [
  ['POST', '/api/dunning/manual', { memberId: 1, ...input }],
  ['PUT', '/api/dunning/1/manual', input],
  ['DELETE', '/api/dunning/1/manual'],
]

describe('manual dunning routes are board only', () => {
  for (const [method, path, body] of ROUTES) {
    test(`${method} ${path}: no token 401, member 403, field leader 403, nothing written`, async () => {
      expect((await app.request(path, { method })).status).toBe(401)
      expect((await call(method, path, 'lead', body)).status).toBe(403)
      expect((await call(method, path, 'anna', body)).status).toBe(403)
      expect(writes).toEqual([])
    })
  }

  test('input is validated: bad stage, channel, dates, amount and semesters are 400', async () => {
    const post = (over: object): Promise<Response> => call('POST', '/api/dunning/manual', 'boss', { memberId: 1, ...input, ...over })
    expect((await post({ stage: 3 })).status).toBe(400)
    expect((await post({ channel: 'fax' })).status).toBe(400)
    expect((await post({ firstSentOn: 'yesterday' })).status).toBe(400)
    expect((await post({ amountCents: 0 })).status).toBe(400)
    expect((await post({ amountCents: 15.5 })).status).toBe(400)
    expect((await post({ semesters: [] })).status).toBe(400)
    expect((await post({ semesters: ['WS 2025/27'] })).status).toBe(400)
    expect((await post({ memberId: 0 })).status).toBe(400)
    expect((await call('DELETE', '/api/dunning/abc/manual', 'boss')).status).toBe(400)
    expect(writes).toEqual([])
  })
})
