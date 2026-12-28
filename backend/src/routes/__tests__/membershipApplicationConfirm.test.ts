// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, spyOn, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'

/**
 * The confirmation link of the application mail. Mail scanners open every
 * link with HEAD and GET before the applicant does. So only the button's POST may confirm, and confirming twice is a success,
 * not an error.
 *
 * The database is a stand-in that answers the two queries involved; what
 * matters here is which request is allowed to change anything.
 */

// Imported modules read these at load time; nothing connects to them. All
// test files share one process, so they are removed again afterwards.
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
  // Lets each test use its own address, so the rate limits don't add up
  TRUST_PROXY: 'true',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

type Row = { id: number; status: string; confirmationExpiresAt: Date | null; confirmedAt: Date | null }

const calls = { update: 0, select: 0 }
let updateResult: Row[] = []
let selectResult: Row[] = []

/** A drizzle query chain that resolves to whatever the test set up */
function chain(result: () => Row[]): unknown {
  const query: Record<string, unknown> = {}
  for (const method of ['set', 'where', 'from', 'limit', 'returning']) {
    query[method] = (): unknown => query
  }
  query['then'] = (resolve: (rows: Row[]) => unknown, reject: (err: unknown) => unknown): Promise<unknown> =>
    Promise.resolve(result()).then(resolve, reject)
  return query
}

const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({
    update: (): unknown => {
      calls.update += 1
      return chain(() => updateResult)
    },
    select: (): unknown => {
      calls.select += 1
      return chain(() => selectResult)
    },
})

const email = await import('../../services/emailService')
const notifyBoard = spyOn(email, 'sendApplicationBoardNotification').mockResolvedValue({} as never)

const { app } = await import('../membershipApplication')
const { confirmationStateOf, CONFIRMED_LINK_DAYS } = await import('../../services/membershipApplicationService')

afterAll(() => {
  restoreDb()
  notifyBoard.mockRestore()
  for (const key of setForThisFile) {
    delete process.env[key]
  }
})

const DAY = 24 * 60 * 60 * 1000
const TOKEN = 'a'.repeat(43)
let address = 0

function request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  address += 1
  return Promise.resolve(
    app.request(path, {
      method,
      headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${address}`, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  )
}

const unconfirmed = (): Row => ({ id: 7, status: 'unconfirmed', confirmationExpiresAt: new Date(Date.now() + DAY), confirmedAt: null })
const pending = (): Row => ({ id: 7, status: 'pending', confirmationExpiresAt: new Date(Date.now() + DAY), confirmedAt: new Date() })

beforeEach(() => {
  calls.update = 0
  calls.select = 0
  updateResult = []
  selectResult = []
  notifyBoard.mockClear()
})

describe('the link in the mail', () => {
  for (const method of ['HEAD', 'GET']) {
    test(`${method} only leads to the page with the button`, async () => {
      selectResult = [unconfirmed()]
      const res = await request(method, `/membership-applications/confirm?token=${TOKEN}`)

      expect(res.status).toBe(303)
      expect(res.headers.get('location')).toBe(`https://portal.example.org/mitgliedsantrag/bestaetigen?token=${TOKEN}`)
      expect(calls.update).toBe(0)
      expect(notifyBoard).not.toHaveBeenCalled()
    })
  }

  test('a malformed token goes straight to the error page', async () => {
    const res = await request('GET', '/membership-applications/confirm?token=short')
    expect(res.headers.get('location')).toBe('https://portal.example.org/mitgliedsantrag/bestaetigt?status=invalid')
  })

  test('HEAD on the status lookup changes nothing either', async () => {
    selectResult = [unconfirmed()]
    const res = await request('HEAD', `/membership-applications/confirm/status?token=${TOKEN}`)

    expect(res.status).toBe(200)
    expect(calls.update).toBe(0)
  })
})

describe('the status lookup', () => {
  test.each([
    ['unconfirmed', [unconfirmed()]],
    ['confirmed', [pending()]],
    ['invalid', []],
  ] as const)('answers %s', async (state, rows) => {
    selectResult = [...rows]
    const res = await request('GET', `/membership-applications/confirm/status?token=${TOKEN}`)

    expect(await res.json()).toEqual({ state })
    expect(calls.update).toBe(0)
  })
})

describe('the button', () => {
  test('confirms, and notifies the board once', async () => {
    updateResult = [pending()]
    const res = await request('POST', '/membership-applications/confirm', { token: TOKEN })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ state: 'confirmed' })
    expect(notifyBoard).toHaveBeenCalledTimes(1)
  })

  test('the board is told in German, whatever language the applicant uses', async () => {
    updateResult = [pending()]
    await request('POST', '/membership-applications/confirm', { token: TOKEN }, { 'x-locale': 'en' })

    expect(notifyBoard).toHaveBeenCalledTimes(1)
    expect((notifyBoard.mock.calls[0] as unknown[])[1]).toBe('de')
  })

  test('pressed again after confirming, says so instead of failing', async () => {
    updateResult = []
    selectResult = [pending()]
    const res = await request('POST', '/membership-applications/confirm', { token: TOKEN })

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ state: 'already-confirmed' })
    expect(notifyBoard).not.toHaveBeenCalled()
  })

  test('an unknown token is an error', async () => {
    const res = await request('POST', '/membership-applications/confirm', { token: TOKEN })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ state: 'invalid' })
    expect(notifyBoard).not.toHaveBeenCalled()
  })

  test('an expired token is an error', async () => {
    selectResult = [{ ...unconfirmed(), confirmationExpiresAt: new Date(Date.now() - DAY) }]
    const res = await request('POST', '/membership-applications/confirm', { token: TOKEN })

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ state: 'invalid' })
  })

  test('a malformed body is an error', async () => {
    const res = await request('POST', '/membership-applications/confirm', { token: 'short' })
    expect(res.status).toBe(400)
  })
})

describe('rate limit', () => {
  test('HEAD probes do not use up the attempts', async () => {
    const limit = Number(process.env['APPLICATION_CONFIRM_RATE_LIMIT'] || 20)
    const headers = { 'x-forwarded-for': '203.0.113.9' }
    const url = `/membership-applications/confirm/status?token=${TOKEN}`

    for (let i = 0; i < limit + 5; i++) {
      await app.request(url, { method: 'HEAD', headers })
    }
    expect((await app.request(url, { headers })).status).toBe(200)

    // ...while GET and POST do count
    for (let i = 0; i < limit; i++) {
      await app.request(url, { headers })
    }
    expect((await app.request(url, { headers })).status).toBe(429)
  })
})

describe('confirmationStateOf', () => {
  const now = new Date('2026-10-16T12:00:00Z')
  const daysAgo = (days: number): Date => new Date(now.getTime() - days * DAY)
  const inDays = (days: number): Date => new Date(now.getTime() + days * DAY)

  test('no application is invalid', () => {
    expect(confirmationStateOf(undefined, now)).toBe('invalid')
  })

  test('unconfirmed counts until the link expires', () => {
    expect(confirmationStateOf({ status: 'unconfirmed', confirmationExpiresAt: inDays(1), confirmedAt: null }, now)).toBe('unconfirmed')
    expect(confirmationStateOf({ status: 'unconfirmed', confirmationExpiresAt: daysAgo(1), confirmedAt: null }, now)).toBe('invalid')
    expect(confirmationStateOf({ status: 'unconfirmed', confirmationExpiresAt: null, confirmedAt: null }, now)).toBe('invalid')
  })

  test('confirmed stays confirmed for a while, also once accepted', () => {
    for (const status of ['pending', 'accepted'] as const) {
      expect(confirmationStateOf({ status, confirmationExpiresAt: daysAgo(3), confirmedAt: daysAgo(1) }, now)).toBe('confirmed')
      expect(
        confirmationStateOf({ status, confirmationExpiresAt: daysAgo(40), confirmedAt: daysAgo(CONFIRMED_LINK_DAYS + 1) }, now)
      ).toBe('invalid')
    }
  })

  test('a rejected application is invalid', () => {
    expect(confirmationStateOf({ status: 'rejected', confirmationExpiresAt: inDays(1), confirmedAt: daysAgo(1) }, now)).toBe('invalid')
  })
})
