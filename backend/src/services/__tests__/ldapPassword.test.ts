// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { resetConfig } from '../../config'

const KEYS = ['AUTHENTIK_URL', 'AUTHENTIK_TOKEN', 'DATABASE_URL', 'SMTP_HOST', 'SMTP_PORT', 'LDAP_URL', 'LDAP_BASE_DN', 'LDAP_ADMIN_PASSWORD']
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
Object.assign(process.env, {
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
})
resetConfig()

const { overrideLdap } = await import('../../ldap')
const { setLdapUserPassword } = await import('../ldapPassword')
const { setAuthentikPassword } = await import('../authentikUsers')

const PASSWORD = 'correct-horse-battery'
const user = { uid: 'anna', dn: 'uid=anna,ou=people,dc=example,dc=org' }
const cfg = { baseUrl: 'https://idp.example.org', token: 'test-token-not-real' }

type Call = { method: string; path: string; body?: string }
function fakeAuthentik(opts: { users?: string[]; setStatus?: number } = {}): { calls: Call[]; fetchFn: typeof fetch } {
  const calls: Call[] = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    const u = new URL(url)
    calls.push({ method: init.method ?? 'GET', path: u.pathname + u.search, body: init.body as string | undefined })
    if (u.pathname === '/api/v3/core/users/') {
      return new Response(JSON.stringify({ results: (opts.users ?? ['anna']).map((username, i) => ({ pk: 7 + i, username })) }))
    }
    return new Response(null, { status: opts.setStatus ?? 204 })
  }) as unknown as typeof fetch
  return { calls, fetchFn }
}

const exops: { oid: string; value: Buffer }[] = []
const client = {
  exop: async (oid: string, value: Buffer): Promise<void> => {
    exops.push({ oid, value })
  },
} as never

let bindResults: boolean[] = []
const binds: { dn: string; password: string }[] = []
let restore: () => void = () => undefined
beforeEach(() => {
  exops.length = 0
  binds.length = 0
  restore = overrideLdap({
    createLdapClient: async (): Promise<never> =>
      ({
        bind: async (dn: string, password: string): Promise<void> => {
          binds.push({ dn, password })
          if (!(bindResults.shift() ?? true)) throw new Error('invalid credentials')
        },
      }) as never,
    safeUnbind: async (): Promise<void> => undefined,
  })
})
afterEach(() => {
  restore()
  delete process.env['AUTHENTIK_URL']
  delete process.env['AUTHENTIK_TOKEN']
  resetConfig()
})
afterAll(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  resetConfig()
})

const withAuthentik = (): void => {
  process.env['AUTHENTIK_URL'] = cfg.baseUrl
  process.env['AUTHENTIK_TOKEN'] = cfg.token
  resetConfig()
}

describe('setLdapUserPassword without authentik', () => {
  test('sets the password with the Password Modify exop, cleartext and never pre-hashed', async () => {
    expect(await setLdapUserPassword(client, user, PASSWORD)).toBe('ldap')
    expect(exops).toHaveLength(1)
    expect(exops[0].oid).toBe('1.3.6.1.4.1.4203.1.11.1')
    const body = exops[0].value
    expect(body.includes(Buffer.from(user.dn))).toBe(true)
    expect(body.includes(Buffer.from(PASSWORD))).toBe(true)
    expect(body.toString()).not.toContain('{SSHA}')
  })
})

describe('setLdapUserPassword with authentik', () => {
  test('sets it in authentik, verifies by bind, writes nothing to LDAP itself', async () => {
    withAuthentik()
    const { calls, fetchFn } = fakeAuthentik()
    bindResults = [true]
    expect(await setLdapUserPassword(client, user, PASSWORD, { fetchFn, delayMs: 0 })).toBe('authentik')
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /api/v3/core/users/?username=anna', 'POST /api/v3/core/users/7/set_password/'])
    expect(JSON.parse(calls[1].body ?? '{}')).toEqual({ password: PASSWORD })
    expect(binds).toEqual([{ dn: user.dn, password: PASSWORD }])
    expect(exops).toEqual([])
  })

  test('the bind may need a moment: retried', async () => {
    withAuthentik()
    bindResults = [false, true]
    expect(await setLdapUserPassword(client, user, PASSWORD, { fetchFn: fakeAuthentik().fetchFn, delayMs: 0 })).toBe('authentik')
    expect(binds).toHaveLength(2)
  })

  test('failed verification: 502 saying the LDAP writeback did not happen', async () => {
    withAuthentik()
    bindResults = [false, false, false]
    const err = await setLdapUserPassword(client, user, PASSWORD, { fetchFn: fakeAuthentik().fetchFn, delayMs: 0 }).catch((e) => e)
    expect(err.status).toBe(502)
    expect(err.message).toContain('LDAP writeback did not happen')
    expect(err.message).not.toContain(PASSWORD)
    expect(exops).toEqual([])
  })

  test('user not in authentik: falls back to the direct LDAP write', async () => {
    withAuthentik()
    const { calls, fetchFn } = fakeAuthentik({ users: [] })
    expect(await setLdapUserPassword(client, user, PASSWORD, { fetchFn, delayMs: 0 })).toBe('ldap')
    expect(calls).toHaveLength(1)
    expect(exops).toHaveLength(1)
    expect(binds).toEqual([])
  })

  test('authentik refuses (e.g. token lacks the permission): 502, no LDAP fallback', async () => {
    withAuthentik()
    const err = await setLdapUserPassword(client, user, PASSWORD, { fetchFn: fakeAuthentik({ setStatus: 403 }).fetchFn, delayMs: 0 }).catch((e) => e)
    expect(err.status).toBe(502)
    expect(exops).toEqual([])
  })
})

describe('setAuthentikPassword', () => {
  test('exact username only', async () => {
    expect(await setAuthentikPassword(cfg, 'anna', PASSWORD, fakeAuthentik({ users: ['anna2'] }).fetchFn)).toBe('not_found')
  })
  test('403 names the missing permission without the password', async () => {
    const err = await setAuthentikPassword(cfg, 'anna', PASSWORD, fakeAuthentik({ setStatus: 403 }).fetchFn).catch((e) => e)
    expect(err.message).toContain('permission')
    expect(err.message).not.toContain(PASSWORD)
  })
  test('unreachable: fixed message', async () => {
    const fetchFn = (async () => {
      throw new Error(`boom ${PASSWORD} https://idp.example.org/secret`)
    }) as unknown as typeof fetch
    const err = await setAuthentikPassword(cfg, 'anna', PASSWORD, fetchFn).catch((e) => e)
    expect(err.message).toBe('authentik unreachable')
  })
})
