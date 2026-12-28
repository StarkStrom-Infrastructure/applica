// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, spyOn, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { signToken } from '../../common/jwt'

/**
 * Resending the confirmation mail from the portal: admin only, only for
 * unconfirmed applications, a new token replaces the old one, and a failing
 * mail server is reported instead of swallowed.
 *
 * Database, LDAP and mail are stand-ins; what matters is the guard, the
 * status codes and which token ends up stored and mailed.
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
  FRONTEND_ORIGIN: 'https://portal.example.org',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  TRUST_PROXY: 'true',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

type Row = { id: number; status: string; firstName: string; emailPrivate: string }

let leader = true
let updateResult: Row[] = []
let selectResult: Array<{ id: number }> = []
let storedSet: Record<string, unknown> | undefined

function chain(result: () => unknown[], onSet?: (v: Record<string, unknown>) => void): unknown {
  const query: Record<string, unknown> = {}
  for (const method of ['where', 'from', 'limit', 'returning']) {
    query[method] = (): unknown => query
  }
  query['set'] = (v: Record<string, unknown>): unknown => {
    onSet?.(v)
    return query
  }
  query['then'] = (resolve: (rows: unknown[]) => unknown, reject: (err: unknown) => unknown): Promise<unknown> =>
    Promise.resolve(result()).then(resolve, reject)
  return query
}

const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({
    update: (): unknown =>
      chain(
        () => updateResult,
        (v) => {
          storedSet = v
        }
      ),
    select: (): unknown => chain(() => selectResult),
})

const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: (): Promise<never> =>
    Promise.resolve({
      search: (): Promise<unknown> => Promise.resolve({ searchEntries: leader ? [{ cn: 'leaders' }] : [] }),
      unbind: (): Promise<void> => Promise.resolve(),
    } as never),
  safeUnbind: (): Promise<void> => Promise.resolve(),
})

const email = await import('../../services/emailService')
const sendMail = spyOn(email, 'sendApplicationConfirmationEmail').mockResolvedValue({} as never)

const { app } = await import('../membershipApplication')
const { hashToken } = await import('../../common/crypto')

afterAll(() => {
  restoreDb()
  restoreLdap()
  sendMail.mockRestore()
  for (const key of setForThisFile) {
    delete process.env[key]
  }
})

const DAY = 24 * 60 * 60 * 1000
let address = 0
let jwt = ''

async function resend(id: number | string, auth: boolean = true): Promise<Response> {
  address += 1
  return Promise.resolve(
    app.request(`/membership-applications/${id}/resend-confirmation`, {
      method: 'POST',
      headers: { 'x-forwarded-for': `198.51.100.${address}`, ...(auth ? { authorization: `Bearer ${jwt}` } : {}) },
    })
  )
}

const unconfirmed = (): Row => ({ id: 7, status: 'unconfirmed', firstName: 'Erika', emailPrivate: 'erika@example.org' })

beforeEach(async () => {
  jwt = await signToken({ sub: 'leader1', exp: Math.floor(Date.now() / 1000) + 3600 }, process.env['JWT_SECRET'] as string)
  leader = true
  updateResult = []
  selectResult = []
  storedSet = undefined
  sendMail.mockClear()
  sendMail.mockImplementation(() => Promise.resolve({} as never))
})

describe('access', () => {
  test('without a login nothing is sent', async () => {
    updateResult = [unconfirmed()]
    const res = await resend(7, false)

    expect(res.status).toBe(401)
    expect(sendMail).not.toHaveBeenCalled()
    expect(storedSet).toBeUndefined()
  })

  test('someone who is not a field leader is turned away', async () => {
    leader = false
    updateResult = [unconfirmed()]
    const res = await resend(7)

    expect(res.status).toBe(403)
    expect(sendMail).not.toHaveBeenCalled()
    expect(storedSet).toBeUndefined()
  })
})

describe('resend', () => {
  test('stores a new token hash and expiry, and mails the same token', async () => {
    updateResult = [unconfirmed()]
    const before = Date.now()
    const res = await resend(7)

    expect(res.status).toBe(200)
    expect(sendMail).toHaveBeenCalledTimes(1)
    const [email, firstName, link, validDays] = sendMail.mock.calls[0] as [string, string, string, number]
    expect(email).toBe('erika@example.org')
    expect(firstName).toBe('Erika')
    expect(validDays).toBe(7)

    const url = new URL(link)
    expect(`${url.origin}${url.pathname}`).toBe('https://portal.example.org/mitgliedsantrag/bestaetigen')
    const token = url.searchParams.get('token') as string
    // The new token is what is stored (as a hash), never the token itself
    expect(storedSet?.['confirmationTokenHash']).toBe(hashToken(token))
    expect(storedSet?.['confirmationTokenHash']).not.toBe(token)
    const expires = (storedSet?.['confirmationExpiresAt'] as Date).getTime()
    expect(expires).toBeGreaterThanOrEqual(before + 7 * DAY)
    expect(expires).toBeLessThanOrEqual(Date.now() + 7 * DAY)
  })

  test('each resend issues a different token, so the old one no longer matches', async () => {
    updateResult = [unconfirmed()]
    await resend(7)
    const first = storedSet?.['confirmationTokenHash']
    await resend(7)
    const second = storedSet?.['confirmationTokenHash']

    expect(first).toBeDefined()
    expect(second).not.toBe(first)
    const tokens = sendMail.mock.calls.map((c) => new URL((c as unknown[])[2] as string).searchParams.get('token') as string)
    expect(hashToken(tokens[1])).toBe(second as string)
    expect(hashToken(tokens[0])).not.toBe(second as string)
  })

  test('an unknown id is a 404', async () => {
    const res = await resend(99)

    expect(res.status).toBe(404)
    expect(sendMail).not.toHaveBeenCalled()
  })

  test('an application that is not unconfirmed is a 409', async () => {
    selectResult = [{ id: 7 }]
    const res = await resend(7)

    expect(res.status).toBe(409)
    expect(sendMail).not.toHaveBeenCalled()
  })

  test('a failing mail server is reported', async () => {
    updateResult = [unconfirmed()]
    sendMail.mockImplementation(() => Promise.reject(new Error('smtp down')))
    const res = await resend(7)

    expect(res.status).toBe(502)
  })

  test('a malformed id is a 400', async () => {
    const res = await resend('abc')
    expect(res.status).toBe(400)
  })
})

describe('rate limit', () => {
  test('stops a flood from one address', async () => {
    updateResult = [unconfirmed()]
    const headers = { authorization: `Bearer ${jwt}`, 'x-forwarded-for': '203.0.113.77' }
    let last = 0
    for (let i = 0; i < 12; i++) {
      last = (await app.request('/membership-applications/7/resend-confirmation', { method: 'POST', headers })).status
    }
    expect(last).toBe(429)
  })
})
