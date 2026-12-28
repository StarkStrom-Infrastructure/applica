// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { Hono } from 'hono'
import { signToken } from '../../common/jwt'

/** CSV import routes: board only. LDAP and the database are stand-ins. */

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


const { overrideDb } = await import('../../db/db')
const rows: unknown[] = []
const fake = {
  execute: async (): Promise<void> => undefined,
  select: () => ({ from: async (): Promise<unknown[]> => [] }),
  insert: () => ({ values: (v: Record<string, unknown>[]) => ({ returning: async (): Promise<unknown[]> => { rows.push(...v); return v.map((r, i) => ({ ...r, id: i + 1, ibanEncrypted: null, bicEncrypted: null })) } }) }),
  transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(fake),
}
const restoreDb = overrideDb(fake)

const { members } = await import('../index')
const { clearPendingImports } = await import('../../services/memberImport')
const app = new Hono().basePath('/api')
app.route('/', members.app)

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const exp = (): number => Math.floor(Date.now() / 1000) + 600
const token = (uid: string): Promise<string> => signToken({ sub: uid, name: 'P', exp: exp() }, SECRET)

let address = 0
async function send(method: string, path: string, uid: string, body?: string | FormData, json = false): Promise<Response> {
  address += 1
  return Promise.resolve(
    app.request(path, {
      method,
      headers: {
        'x-forwarded-for': `198.51.100.${address % 250}`,
        ...(json ? { 'content-type': 'application/json' } : {}),
        authorization: `Bearer ${await token(uid)}`,
      },
      body,
    })
  )
}
const upload = (text: string, uid: string): Promise<Response> => {
  const form = new FormData()
  form.set('file', new File([text], 'm.csv', { type: 'text/csv' }))
  return send('POST', '/api/members/import/dry-run', uid, form)
}
const CSV = 'Vorname;Nachname;Startdatum;Zahlungsweise\nErika;Muster;01.04.2024;transfer\n'

beforeEach(() => {
  rows.length = 0
  clearPendingImports()
  for (const key of Object.keys(groups)) delete groups[key]
  groups['cn=leaders,dc=example,dc=org'] = ['lead', 'boss']
  groups['cn=board,dc=example,dc=org'] = ['boss']
})

describe('member CSV import routes are board-only', () => {
  test('a field leader gets 403 on every endpoint', async () => {
    expect((await send('GET', '/api/members/import/template', 'lead')).status).toBe(403)
    expect((await upload(CSV, 'lead')).status).toBe(403)
    expect((await send('POST', '/api/members/import/commit', 'lead', JSON.stringify({ token: 'x'.repeat(43) }), true)).status).toBe(403)
    expect((await send('POST', '/api/members/import/errors', 'lead', JSON.stringify({ token: 'x'.repeat(43) }), true)).status).toBe(403)
  })

  test('without a login: 401', async () => {
    expect((await app.request('/api/members/import/template')).status).toBe(401)
  })

  test('the board downloads the template: BOM, semicolons, attachment', async () => {
    const res = await send('GET', '/api/members/import/template', 'boss')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain('attachment')
    // Response.text() drops the byte order mark, so look at the bytes
    const text = Buffer.from(await res.arrayBuffer()).toString('utf8')
    expect(text.startsWith('\uFEFFMitgliedsnummer;Vorname;Nachname')).toBe(true)
  })

  test('dry run, then commit of exactly that result', async () => {
    const dry = await upload(CSV, 'boss')
    expect(dry.status).toBe(200)
    const body = (await dry.json()) as { token: string; counts: { create: number }; rows: Array<{ status: string }> }
    expect(body.counts.create).toBe(1)
    expect(rows).toHaveLength(0)
    // another board member (or leader) cannot use the token
    groups['cn=board,dc=example,dc=org'] = ['boss', 'boss2']
    groups['cn=leaders,dc=example,dc=org'] = ['lead', 'boss', 'boss2']
    expect((await send('POST', '/api/members/import/commit', 'boss2', JSON.stringify({ token: body.token, autoLinkLdap: false }), true)).status).toBe(404)
    const commit = await send('POST', '/api/members/import/commit', 'boss', JSON.stringify({ token: body.token, autoLinkLdap: false }), true)
    expect(commit.status).toBe(201)
    expect(await commit.json()).toMatchObject({ imported: 1, skippedDuplicates: 0, errors: 0 })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ firstName: 'Erika' })
    expect((rows[0] as Record<string, unknown>)['ldapUid']).toBeUndefined()
  })

  test('file problems: no file, wrong columns, over 1 MB', async () => {
    expect((await send('POST', '/api/members/import/dry-run', 'boss', new FormData())).status).toBe(400)
    expect((await upload('Foo;Bar\n1;2', 'boss')).status).toBe(400)
    expect((await upload('x'.repeat(1024 * 1024 + 1), 'boss')).status).toBe(413)
  })
})
