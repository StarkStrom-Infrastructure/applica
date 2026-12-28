// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { Hono } from 'hono'
import { signToken } from '../../common/jwt'

/**
 * The SEPA run routes are board only (no token 401, member and field leader
 * 403). LDAP (an in-memory directory) and the database are stand-ins.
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
  SEPA_CREDITOR_ID: 'DE98ZZZ09999999999',
  SEPA_CREDITOR_IBAN: 'DE02120300000000202051',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()
const SECRET = process.env['JWT_SECRET'] as string

const groups: Record<string, string[]> = {}
const people: Record<string, { dn: string; mail: string }> = {}
const modified: string[] = []
const deleted: string[] = []

const fakeClient = {
  search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
    const member = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1]
    if (member !== undefined) return { searchEntries: (groups[dn] ?? []).includes(member) ? [{ dn }] : [] }
    const uid = /^\(uid=(.*)\)$/.exec(opts.filter)?.[1] ?? ''
    const p = people[uid]
    return {
      searchEntries: p ? [{ dn: p.dn, uid, mail: p.mail, givenName: 'G', sn: 'S', cn: 'G S', objectClass: ['inetOrgPerson'] }] : [],
    }
  },
  modify: async (dn: string): Promise<void> => {
    modified.push(dn)
  },
  del: async (dn: string): Promise<void> => {
    deleted.push(dn)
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

let selectRows: Record<string, unknown>[] = []
function chain(): unknown {
  const query: Record<string, unknown> = {}
  for (const method of ['from', 'limit', 'orderBy', 'set', 'returning', 'where', '$dynamic', 'offset']) {
    query[method] = (): unknown => query
  }
  query['then'] = (resolve: (rows: unknown[]) => unknown, reject: (err: unknown) => unknown): Promise<unknown> =>
    Promise.resolve(selectRows).then(resolve, reject)
  return query
}
const { overrideDb } = await import('../../db/db')
const inserted: Record<string, unknown>[] = []
const insertStub = (): unknown => ({
  values: (v: Record<string, unknown>): Promise<void> => {
    inserted.push(v)
    return Promise.resolve()
  },
})
const restoreDb = overrideDb({ select: chain, update: chain, insert: insertStub, delete: chain, query: {} })

const { sepa } = await import('../index')
const app = new Hono().basePath('/api')
app.route('/', sepa.app)

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const exp = (): number => Math.floor(Date.now() / 1000) + 600
const token = (uid: string): Promise<string> => signToken({ sub: uid, name: 'P', exp: exp() }, SECRET)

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

const person = (uid: string): { dn: string; mail: string } => ({
  dn: `uid=${uid},ou=people,dc=example,dc=org`,
  mail: `${uid}@example.org`,
})

beforeEach(() => {
  for (const key of Object.keys(groups)) delete groups[key]
  for (const key of Object.keys(people)) delete people[key]
  groups['cn=leaders,dc=example,dc=org'] = ['lead', 'boss']
  groups['cn=board,dc=example,dc=org'] = ['boss']
  Object.assign(people, { lead: person('lead'), boss: person('boss'), anna: person('anna') })
  modified.length = 0
  selectRows = []
})


const ROUTES: [string, string, unknown?][] = [
  ['GET', '/api/sepa/settings'],
  ['GET', '/api/sepa/runs'],
  ['POST', '/api/sepa/runs', { collectionDate: '2030-01-14', amountCents: 1500, remittanceInfo: 'Beitrag' }],
  ['GET', '/api/sepa/runs/1'],
  ['PATCH', '/api/sepa/runs/1', { amountCents: 1600 }],
  ['DELETE', '/api/sepa/runs/1/items/2'],
  ['POST', '/api/sepa/runs/1/prenotifications'],
  ['POST', '/api/sepa/runs/1/export'],
  ['POST', '/api/sepa/runs/1/cancel'],
  ['POST', '/api/sepa/runs/1/items/2/return', { code: 'MD01', returnedOn: '2030-01-20' }],
  ['DELETE', '/api/sepa/runs/1/items/2/return'],
]

describe('SEPA run routes are board only', () => {
  for (const [method, path, body] of ROUTES) {
    test(`${method} ${path}: no token 401, member 403, field leader 403`, async () => {
      expect((await app.request(path, { method })).status).toBe(401)
      groups['cn=members,dc=example,dc=org'] = ['anna']
      expect((await call(method, path, 'lead', body)).status).toBe(403)
      expect((await call(method, path, 'anna', body)).status).toBe(403)
    })
  }

  test('the board gets through: settings, and a run that does not exist is 404', async () => {
    const settings = await call('GET', '/api/sepa/settings', 'boss')
    expect(settings.status).toBe(200)
    expect(await settings.json()).toMatchObject({ configured: true, prenotificationDays: 14, creditorId: 'DE98ZZZ09999999999' })
    selectRows = []
    expect((await call('GET', '/api/sepa/runs/1', 'boss')).status).toBe(404)
  })

  test('input is validated: bad ids, dates, amounts and empty patches are 400', async () => {
    expect((await call('GET', '/api/sepa/runs/abc', 'boss')).status).toBe(400)
    expect((await call('POST', '/api/sepa/runs', 'boss', { collectionDate: 'soon', amountCents: 1500, remittanceInfo: 'x' })).status).toBe(400)
    expect((await call('POST', '/api/sepa/runs', 'boss', { collectionDate: '2030-01-14', amountCents: 0, remittanceInfo: 'x' })).status).toBe(400)
    expect((await call('POST', '/api/sepa/runs', 'boss', { collectionDate: '2030-01-14', amountCents: 15.5, remittanceInfo: 'x' })).status).toBe(400)
    expect((await call('PATCH', '/api/sepa/runs/1', 'boss', {})).status).toBe(400)
    const ret = '/api/sepa/runs/1/items/2/return'
    expect((await call('POST', ret, 'boss', { code: 'XX99', returnedOn: '2030-01-20' })).status).toBe(400)
    expect((await call('POST', ret, 'boss', { code: 'MD01', returnedOn: 'yesterday' })).status).toBe(400)
    expect((await call('POST', ret, 'boss', { code: 'MD01', returnedOn: '2030-01-20', feeCents: -1 })).status).toBe(400)
    expect((await call('POST', ret, 'boss', { code: 'MD01', returnedOn: '2026-02-30' })).status).toBe(400)
  })
})
