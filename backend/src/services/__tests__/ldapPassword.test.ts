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

const modifies: { dn: string; changes: { modification: { type: string; values: string[] } }[] }[] = []
const client = {
  modify: async (dn: string, changes: never[]): Promise<void> => {
    modifies.push({ dn, changes })
  },
} as never

let bindResults: boolean[] = []
const binds: { dn: string; password: string }[] = []
let restore: () => void = () => undefined
beforeEach(() => {
  modifies.length = 0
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
  test('replaces userPassword with an SSHA hash, never the plain password', async () => {
    expect(await setLdapUserPassword(client, user, PASSWORD)).toBe('ldap')
    expect(modifies).toHaveLength(1)
    expect(modifies[0].dn).toBe(user.dn)
    const mod = modifies[0].changes[0] as unknown as { operation: string; modification: { type: string; values: string[] } }
    expect(mod.operation).toBe('replace')
    expect(mod.modification.type).toBe('userPassword')
    expect(mod.modification.values[0]).toStartWith('{SSHA}')
    expect(JSON.stringify(modifies)).not.toContain(PASSWORD)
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
    expect(modifies).toEqual([])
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
    expect(modifies).toEqual([])
  })

  test('user not in authentik: falls back to the direct LDAP write', async () => {
    withAuthentik()
    const { calls, fetchFn } = fakeAuthentik({ users: [] })
    expect(await setLdapUserPassword(client, user, PASSWORD, { fetchFn, delayMs: 0 })).toBe('ldap')
    expect(calls).toHaveLength(1)
    expect(modifies).toHaveLength(1)
    expect(binds).toEqual([])
  })

  test('authentik refuses (e.g. token lacks the permission): 502, no LDAP fallback', async () => {
    withAuthentik()
    const err = await setLdapUserPassword(client, user, PASSWORD, { fetchFn: fakeAuthentik({ setStatus: 403 }).fetchFn, delayMs: 0 }).catch((e) => e)
    expect(err.status).toBe(502)
    expect(modifies).toEqual([])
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
