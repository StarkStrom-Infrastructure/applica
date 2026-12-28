// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, afterAll } from 'bun:test'
import { resetConfig } from '../../config'

/** Refused password logins: one answer for all, and a limit per account */

const setForThisFile: string[] = []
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
  TRUST_PROXY: 'true',
  LOGIN_ACCOUNT_FAILURE_LIMIT: '3',
  LOGIN_RATE_LIMIT: '1000',
  RATE_LIMIT_TRUSTED_NETWORKS: '192.0.2.0/24',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

// alice leads a field, bob and carol are plain members, anybody else does not exist
const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => ({
    search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
      if (dn.startsWith('ou=people')) {
        const uid = /\(uid=\s*(alice|bob|carol)\s*\)/i.exec(opts.filter)?.[1]?.toLowerCase()
        return { searchEntries: uid ? [{ dn: `uid=${uid},ou=people,dc=example,dc=org`, uid, cn: uid }] : [] }
      }
      return { searchEntries: opts.filter.includes('alice') && dn.startsWith('cn=leaders') ? [{ dn }] : [] }
    },
    unbind: async (): Promise<void> => undefined,
  }) as never,
  createLdapClient: async (): Promise<never> => ({
    bind: async (_dn: string, password: string): Promise<void> => {
      if (password !== 'right') throw new Error('invalid credentials')
    },
    unbind: async (): Promise<void> => undefined,
  }) as never,
  safeUnbind: async (): Promise<void> => undefined,
} as never)

const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({ insert: () => ({ values: async (): Promise<void> => undefined }), query: {} } as never)

const { app: auth } = await import('../auth')
const { loginFailureLimit } = await import('../../common/loginFailures')

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const login = async (userName: string, password: string, ip: string, env?: object): Promise<{ status: number; body: string }> => {
  const body = JSON.stringify({ userName, password })
  const res = await auth.request('/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': String(body.length), 'x-forwarded-for': ip },
    body,
  }, env)
  return { status: res.status, body: await res.text() }
}

describe('refused logins', () => {
  test('wrong password, missing role and unknown name get the same answer', async () => {
    const wrong = await login('alice', 'wrong', '198.51.100.1')
    expect(wrong.status).toBe(401)
    expect(await login('bob', 'right', '198.51.100.2')).toEqual(wrong)
    expect(await login('nobody', 'right', '198.51.100.3')).toEqual(wrong)
  })
})

describe('failures per account', () => {
  test('a flood of failures does not keep the owner out, one typo included', async () => {
    for (let i = 1; i <= 30; i++) expect((await login('ALICE', 'wrong', `203.0.113.${i}`)).status).toBe(401)
    expect((await login('alice', 'wrong', '198.51.100.200')).status).toBe(401)
    expect((await login(' alice ', 'right', '198.51.100.200')).status).toBe(200)
  })

  test('over the limit an address has three failures, then it waits', async () => {
    for (let i = 0; i < 3; i++) expect((await login('alice', 'wrong', '203.0.113.200')).status).toBe(401)
    expect((await login('alice', 'right', '203.0.113.200')).status).toBe(429)
    // trusted networks are outside the limit
    for (let i = 0; i < 4; i++) await login('alice', 'wrong', '192.0.2.9')
    expect((await login('alice', 'right', '192.0.2.9')).status).toBe(200)
  })

  test('unknown names and accounts without access are limited the same way', async () => {
    for (const [name, password] of [['ghost', 'x'], ['carol', 'right']] as const) {
      const statuses = []
      for (let i = 0; i < 4; i++) statuses.push((await login(name, password, `198.18.${name.length}.1`)).status)
      expect(statuses).toEqual([401, 401, 401, 429])
    }
  })

  test('behind a proxy without TRUST_PROXY nobody is refused for an account', async () => {
    process.env['TRUST_PROXY'] = 'false'
    resetConfig()
    // one socket address for everybody: the proxy's
    const proxy = { requestIP: () => ({ address: '10.0.0.1', family: 'IPv4', port: 1 }) }
    try {
      for (let i = 1; i <= 8; i++) expect((await login('alice', 'wrong', `203.0.113.${i}`, proxy)).status).toBe(401)
      expect((await login('alice', 'right', '198.51.100.201', proxy)).status).toBe(200)
    } finally {
      process.env['TRUST_PROXY'] = 'true'
      resetConfig()
    }
  })
})

describe('loginFailureLimit', () => {
  test('successful logins do not count', () => {
    const attempt = loginFailureLimit(1, 60_000)
    for (let i = 0; i < 5; i++) {
      const a = attempt('u', 'a')
      expect(a.allowed).toBe(true)
      a.succeeded()
    }
  })

  test('an address is only refused once the account is over the limit and its own attempts are used up', () => {
    const attempt = loginFailureLimit(5, 60_000)
    const tries = (source: string, n: number): boolean[] => Array.from({ length: n }, () => attempt('u', source).allowed)
    expect(tries('a', 5)).toEqual([true, true, true, true, true])
    expect(tries('a', 1)).toEqual([false])
    expect(tries('b', 4)).toEqual([true, true, true, false])
  })

  test('the map is bounded: the oldest account and source make room', () => {
    const attempt = loginFailureLimit(1, 60_000, { accounts: 2, sources: 2 })
    for (let i = 0; i < 3; i++) attempt('first', 'a')
    expect(attempt('first', 'a').allowed).toBe(false)
    attempt('first', 'b')
    attempt('first', 'c')
    expect(attempt('first', 'a').allowed).toBe(true)
    for (let i = 0; i < 3; i++) attempt('second', 'a')
    attempt('third', 'a')
    attempt('fourth', 'a')
    expect(attempt('second', 'a').allowed).toBe(true)
  })

  test('is forgotten after the window', async () => {
    const attempt = loginFailureLimit(1, 20)
    for (let i = 0; i < 3; i++) attempt('u', 'a')
    expect(attempt('u', 'a').allowed).toBe(false)
    await Bun.sleep(30)
    expect(attempt('u', 'a').allowed).toBe(true)
  })
})
