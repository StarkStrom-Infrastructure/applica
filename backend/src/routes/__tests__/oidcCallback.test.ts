// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeAll, afterAll } from 'bun:test'
import { resetConfig } from '../../config'

/**
 * GET /auth/oidc/callback decides who gets which token. The provider is a
 * small local stand-in, the directory groups are in memory.
 */

const provider = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(req): Promise<Response> {
    const issuer = `http://127.0.0.1:${provider.port}`
    if (new URL(req.url).pathname === '/.well-known/openid-configuration') {
      return Response.json({
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
      })
    }
    // The code names the user: "<uid>" or "<uid>.mfa"
    const [uid, mfa] = String((await req.formData()).get('code')).split('.')
    const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
    const now = Math.floor(Date.now() / 1000)
    const claims = { iss: issuer, sub: uid, aud: 'portal', iat: now, exp: now + 60, preferred_username: uid, amr: mfa ? [mfa] : [] }
    return Response.json({
      access_token: 'unused',
      token_type: 'bearer',
      id_token: `${part({ alg: 'RS256' })}.${part(claims)}.c2ln`,
    })
  },
})

const env: Record<string, string> = {
  AUTH_MODE: 'both',
  OIDC_ISSUER: `http://127.0.0.1:${provider.port}`,
  OIDC_CLIENT_ID: 'portal',
  OIDC_CLIENT_SECRET: 'secret',
  OIDC_REDIRECT_URI: 'https://api.example.org/api/auth/oidc/callback',
  OIDC_ALLOW_INSECURE: 'true',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  LDAP_BOARD_DN: 'cn=board,dc=example,dc=org',
  LDAP_MEMBER_GROUP_DN: 'cn=members,dc=example,dc=org',
  MEMBER_SELF_SERVICE: 'true',
  MEMBER_REQUIRE_MFA: 'true',
}
const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
Object.assign(process.env, env)
resetConfig()

const groups: Record<string, string[]> = {
  'cn=leaders,dc=example,dc=org': ['leader'],
  'cn=board,dc=example,dc=org': ['chair'],
  'cn=members,dc=example,dc=org': ['member'],
}

const { overrideLdap } = await import('../../ldap')
const { overrideDb } = await import('../../db/db')
const { flushAuditLog } = await import('../../services/auditLog')
const { app } = await import('../auth')
const { sealHandshake } = await import('../../auth/oidc')

let restoreLdap: () => void
let restoreDb: () => void
beforeAll(() => {
  // Audit entries must not queue up against an unreachable database
  restoreDb = overrideDb({ insert: () => ({ values: async (): Promise<void> => undefined }) } as never)
  const client = {
    search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
      const uid = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1] ?? ''
      return { searchEntries: groups[dn]?.includes(uid) ? [{ dn }] : [] }
    },
    unbind: async (): Promise<void> => undefined,
  }
  restoreLdap = overrideLdap({
    getLdapClient: async (): Promise<never> => client as never,
    safeUnbind: async (): Promise<void> => undefined,
  })
})
afterAll(async () => {
  await flushAuditLog()
  restoreDb()
  restoreLdap()
  await provider.stop(true)
  for (const [key, value] of Object.entries(before)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  resetConfig()
})

const handshake = (age = 0): string => sealHandshake({ state: 'the-state', codeVerifier: 'v'.repeat(43), createdAt: Date.now() - age })

async function callback(code: string, options: { cookie?: string | null; state?: string } = {}): Promise<{ location: string; token: string | null }> {
  const cookie = options.cookie === undefined ? handshake() : options.cookie
  const res = await app.request(`/auth/oidc/callback?code=${code}&state=${options.state ?? 'the-state'}`, {
    headers: cookie === null ? {} : { Cookie: `oidc_handshake=${encodeURIComponent(cookie)}` },
  })
  expect(res.status).toBe(303)
  const token = res.headers.getSetCookie().map((c) => /^jwtToken=([^;]+)/.exec(c)?.[1]).find(Boolean) ?? null
  return { location: (res.headers.get('location') as string).replace(env['FRONTEND_ORIGIN'] as string, ''), token }
}

const claims = (token: string | null): Record<string, unknown> => JSON.parse(Buffer.from((token as string).split('.')[1] as string, 'base64url').toString())

describe('GET /auth/oidc/callback', () => {
  test.each([
    ['no handshake cookie', { cookie: null }],
    ['a forged cookie', { cookie: 'forged' }],
    ['an expired handshake', { cookie: handshake(11 * 60_000) }],
  ])('%s gives no token', async (_name, options) => {
    expect(await callback('leader', options)).toEqual({ location: '/login?error=oidc_state', token: null })
  })

  test('a state that does not match gives no token', async () => {
    expect(await callback('leader', { state: 'another' })).toEqual({ location: '/login?error=oidc_failed', token: null })
  })

  test.each(['leader', 'chair'])('%s gets a portal token without a role', async (uid) => {
    const { location, token } = await callback(uid)
    expect(location).toBe('/members')
    expect(claims(token)).toMatchObject({ sub: uid })
    expect(claims(token)['role']).toBeUndefined()
  })

  test('an account in no group gets no token', async () => {
    expect(await callback('stranger.mfa')).toEqual({ location: '/login?error=not_allowed', token: null })
  })

  test('a member without a second factor gets no token', async () => {
    expect(await callback('member')).toEqual({ location: '/login?error=mfa_required', token: null })
  })

  test('a member with a second factor gets a member token only', async () => {
    const { location, token } = await callback('member.mfa')
    expect(location).toBe('/my-data')
    expect(claims(token)).toMatchObject({ sub: 'member', role: 'member' })
  })
})
