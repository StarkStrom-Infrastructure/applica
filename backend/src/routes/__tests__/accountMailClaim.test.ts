// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, test, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { Hono } from 'hono'
import { signToken } from '../../common/jwt'

/** A new account never takes a club address or one that is in use; mailboxes are the board's */

const set: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  LDAP_BOARD_DN: 'cn=board,dc=example,dc=org',
  ORG_MAIL_DOMAIN: 'club.example.org',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    set.push(key)
  }
}
resetConfig()

const groups: Record<string, string[]> = { 'cn=leaders,dc=example,dc=org': ['lead', 'boss'], 'cn=board,dc=example,dc=org': ['boss'] }
type P = Record<string, unknown> & { dn: string }
const people: Record<string, P> = {
  anna: { dn: 'uid=anna,ou=people,dc=example,dc=org', uid: 'anna', mail: 'anna@elsewhere.example', objectClass: ['inetOrgPerson'] },
}
const added: Array<Record<string, unknown>> = []

const fakeClient = {
  search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
    if (opts.filter === '(objectClass=*)') return { searchEntries: groups[dn] ? [{ dn, memberUid: groups[dn] }] : [] }
    const member = /^\(memberuid=(.*)\)$/i.exec(opts.filter)?.[1]
    if (member !== undefined) return { searchEntries: (groups[dn] ?? []).includes(member) ? [{ dn }] : [] }
    const mail = /^\(\|\(mail=(.*?)\)\(mailAlias=/.exec(opts.filter)?.[1]
    if (mail !== undefined) return { searchEntries: Object.values(people).filter((p) => p['mail'] === mail) }
    const uid = /^\(uid=(.*)\)$/.exec(opts.filter)?.[1]
    if (uid !== undefined) return { searchEntries: people[uid] ? [people[uid]] : [] }
    return { searchEntries: [] }
  },
  add: async (dn: string, entry: Record<string, unknown>): Promise<void> => {
    added.push(entry)
    people[String(entry['uid'])] = { dn, ...entry }
  },
  modify: async (): Promise<void> => undefined,
  exop: async (): Promise<void> => undefined,
  del: async (): Promise<void> => undefined,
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

const row: Record<string, unknown> = { id: 7, firstName: 'Eve', lastName: 'Probe', ldapUid: null, emailUniversity: null, emailPrivate: null }
function chain(rows: () => unknown[]): unknown {
  const q: Record<string, unknown> = {}
  for (const m of ['from', 'limit', 'orderBy', 'set', 'values', 'returning', 'where', '$dynamic']) q[m] = (): unknown => q
  q['then'] = (ok: (r: unknown[]) => unknown, no: (e: unknown) => unknown): Promise<unknown> => Promise.resolve(rows()).then(ok, no)
  return q
}
const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({
  // A select of the id alone asks whether a username is taken: no
  select: (cols?: Record<string, unknown>) => chain(() => (cols && Object.keys(cols).join() === 'id' ? [] : [row])),
  update: () => chain(() => [row]),
  insert: () => chain(() => [row]),
  delete: () => chain(() => []),
  query: {},
})

const { ldapUser, members } = await import('../index')
const app = new Hono().basePath('/api')
app.route('/', ldapUser.app)
app.route('/', members.app)

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const key of set) delete process.env[key]
  resetConfig()
})

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const token = await signToken({ sub: 'lead', name: 'L', exp: Math.floor(Date.now() / 1000) + 600 }, process.env['JWT_SECRET'] as string)
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${token}` }
  return app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
}

async function createWith(university: string, priv: string | null): Promise<unknown> {
  Object.assign(row, { emailUniversity: university, emailPrivate: priv, ldapUid: null })
  expect((await call('POST', '/api/members/7/create-ldap-user')).status).toBe(201)
  return added.at(-1)?.['mail']
}

describe('accounts created by a field leader', () => {
  test('an address of the club domain or of another entry is not taken over', async () => {
    expect(await createWith('boss@CLUB.example.org', 'eve@elsewhere.example')).toBe('eve@elsewhere.example')
    expect(await createWith('anna@elsewhere.example', null)).toMatch(/@example\.com$/)
    expect(await createWith('new@uni.example', null)).toBe('new@uni.example')
  })

  test('switching a mailbox on is for the board', async () => {
    const res = await call('PUT', '/api/ldap/users/anna', { mail: 'anna@elsewhere.example', givenName: 'A', sn: 'B', mailEnabled: true })
    expect(res.status).toBe(403)
  })
})
