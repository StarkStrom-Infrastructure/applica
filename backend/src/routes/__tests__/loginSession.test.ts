// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, afterAll, beforeEach } from 'bun:test'
import { decode } from 'hono/jwt'
import { resetConfig } from '../../config'

/**
 * What a password login leaves behind: a token for the stored uid, no open
 * LDAP connection, and no large request bodies.
 */

for (const [key, value] of Object.entries({
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
})) {
  process.env[key] ??= value
}
resetConfig()

let unbound = 0
const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => ({
    // Like the directory: uid and memberUid match despite surrounding blanks
    search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
      if (dn.startsWith('ou=people')) return { searchEntries: [{ dn: 'uid=alice,ou=people,dc=example,dc=org', uid: 'alice', cn: 'Alice' }] }
      return { searchEntries: opts.filter.includes('alice') && dn.startsWith('cn=leaders') ? [{ dn }] : [] }
    },
    unbind: async (): Promise<void> => undefined,
  }) as never,
  createLdapClient: async (): Promise<never> => ({
    bind: async (_dn: string, password: string): Promise<void> => {
      if (password !== 'right') throw new Error('invalid credentials')
    },
    unbind: async (): Promise<void> => {
      unbound++
    },
  }) as never,
  safeUnbind: async (client?: { unbind: () => Promise<void> }): Promise<void> => client?.unbind(),
} as never)

const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({ insert: () => ({ values: async (): Promise<void> => undefined }), query: {} })

const { app: auth } = await import('../auth')

afterAll(() => {
  restoreLdap()
  restoreDb()
})
beforeEach(() => {
  unbound = 0
})

let address = 0
const post = (body: unknown) => {
  const text = JSON.stringify(body)
  return auth.request('/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': String(text.length), 'x-forwarded-for': `203.0.113.${++address}` },
    body: text,
  })
}

describe('POST /auth/login', () => {
  test('the token names the uid as stored, not as typed', async () => {
    const res = await post({ userName: ' alice ', password: 'right' })
    expect(res.status).toBe(200)
    const { token } = (await res.json()) as { token: string }
    expect(decode(token).payload['sub']).toBe('alice')
  })

  test('a wrong password closes the connection it opened', async () => {
    expect((await post({ userName: 'alice', password: 'wrong' })).status).toBe(401)
    expect(unbound).toBe(1)
  })

  test('refuses a large body', async () => {
    expect((await post({ userName: 'alice', password: 'right', padding: 'x'.repeat(20_000) })).status).toBe(413)
  })

  test('refuses over-long credentials', async () => {
    expect((await post({ userName: 'a'.repeat(300), password: 'right' })).status).toBe(400)
  })
})
