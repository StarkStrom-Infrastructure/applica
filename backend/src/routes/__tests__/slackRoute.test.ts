// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, spyOn, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { Hono } from 'hono'
import { signToken } from '../../common/jwt'

/** Slack comparison: board only, off without SLACK_BOT_TOKEN. LDAP, Slack and the database are stand-ins. */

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
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
const SECRET = process.env['JWT_SECRET'] as string
const hadToken = process.env['SLACK_BOT_TOKEN']
resetConfig()

const groups: Record<string, string[]> = {
  'cn=leaders,dc=example,dc=org': ['lead', 'boss'],
  'cn=board,dc=example,dc=org': ['boss'],
}
const fakeClient = {
  search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
    const uid = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1] ?? ''
    return { searchEntries: (groups[dn] ?? []).includes(uid) ? [{ dn }] : [] }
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

let memberRows: Record<string, unknown>[] = []
const query: Record<string, unknown> = {}
query['from'] = (): unknown => query
query['then'] = (resolve: (rows: unknown[]) => unknown, reject: (err: unknown) => unknown): Promise<unknown> => Promise.resolve(memberRows).then(resolve, reject)
const audits: Record<string, unknown>[] = []
const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({
  select: () => query,
  insert: () => ({ values: async (v: Record<string, unknown>): Promise<void> => void audits.push(v) }),
  query: {},
})

const realFetch = globalThis.fetch
let slackAnswer: () => Response = () => new Response(JSON.stringify({ ok: true, members: [] }))
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  if (String(url).startsWith('https://slack.com/')) return slackAnswer()
  return realFetch(url, init)
}) as typeof fetch

const { slack } = await import('../index')
const { resetSlackSnapshot, startSlackJob, refreshSlack } = await import('../../services/slackReport')
const { logger } = await import('../../common/logger')
const { flushAuditLog } = await import('../../services/auditLog')
const app = new Hono().basePath('/api')
app.route('/', slack.app)

afterAll(() => {
  globalThis.fetch = realFetch
  restoreLdap()
  restoreDb()
  for (const key of setForThisFile) delete process.env[key]
  if (hadToken === undefined) delete process.env['SLACK_BOT_TOKEN']
  resetConfig()
})

let address = 0
async function call(method: string, path: string, who: string): Promise<Response> {
  address += 1
  const jwt = await signToken({ sub: who, name: 'P', exp: Math.floor(Date.now() / 1000) + 600 }, SECRET)
  return Promise.resolve(app.request(path, { method, headers: { 'x-forwarded-for': `203.0.113.${address % 250}`, authorization: `Bearer ${jwt}` } }))
}

const enable = (): void => {
  process.env['SLACK_BOT_TOKEN'] = 'xoxb-test-token'
  resetConfig()
}

beforeEach(() => {
  delete process.env['SLACK_BOT_TOKEN']
  resetConfig()
  resetSlackSnapshot()
  audits.length = 0
  memberRows = [{ firstName: 'Anna', lastName: 'A', emailPrivate: 'anna@example.org', emailUniversity: null, membershipEndDate: null }]
  slackAnswer = (): Response =>
    new Response(JSON.stringify({ ok: true, members: [{ id: 'U1', profile: { email: 'Other@Example.org', display_name: 'Other' } }] }))
})

describe('/slack', () => {
  test('feature off without SLACK_BOT_TOKEN: 409 for the board', async () => {
    expect((await call('GET', '/api/slack/report', 'boss')).status).toBe(409)
    expect((await call('POST', '/api/slack/refresh', 'boss')).status).toBe(409)
  })

  test('board only: field leaders get 403', async () => {
    enable()
    expect((await call('GET', '/api/slack/report', 'lead')).status).toBe(403)
    expect((await call('POST', '/api/slack/refresh', 'lead')).status).toBe(403)
  })

  type Body = { status: { running: boolean; lastError: boolean; lastAttemptAt: string | null }; report: null | { counts: Record<string, number>; emailsMissing: boolean; slackWithoutMembership: { email: string }[]; membersWithoutSlack: { name: string }[] } }
  const settled = async (): Promise<Body> => {
    for (let i = 0; i < 100; i++) {
      const res = await call('GET', '/api/slack/report', 'boss')
      const body = (await res.json()) as Body
      if (!body.status.running) return body
      await new Promise((r) => setTimeout(r, 5))
    }
    throw new Error('fetch did not finish')
  }

  test('report is empty before the first fetch and never cached', async () => {
    enable()
    const res = await call('GET', '/api/slack/report', 'boss')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(((await res.json()) as Body).report).toBeNull()
  })

  test('refresh answers 202, fetches in the background and audits the operator only', async () => {
    enable()
    const res = await call('POST', '/api/slack/refresh', 'boss')
    expect(res.status).toBe(202)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await settled()
    expect(body.status.lastError).toBe(false)
    expect(body.report?.counts).toMatchObject({ slackWithoutMembership: 1, membersWithoutSlack: 1 })
    expect(body.report?.slackWithoutMembership[0]?.email).toBe('other@example.org')
    expect(body.report?.membersWithoutSlack[0]?.name).toBe('Anna A')
    await flushAuditLog()
    expect(audits.length).toBe(1)
    expect(audits[0]).toMatchObject({ action: 'SLACK_REFRESHED', actorUid: 'boss' })
    expect(JSON.stringify(audits[0])).not.toContain('example.org')
  })

  test('a failing Slack shows a generic error state, no details and no report', async () => {
    enable()
    slackAnswer = (): Response => new Response(JSON.stringify({ ok: false, error: 'invalid_auth' }))
    expect((await call('POST', '/api/slack/refresh', 'boss')).status).toBe(202)
    const body = await settled()
    expect(body.status.lastError).toBe(true)
    expect(body.status.lastAttemptAt).not.toBeNull()
    expect(body.report).toBeNull()
    expect(JSON.stringify(body)).not.toContain('invalid_auth')
  })

  test('without email addresses from Slack (scope missing) the lists stay empty and the flag is set', async () => {
    enable()
    slackAnswer = (): Response => new Response(JSON.stringify({ ok: true, members: [{ id: 'U1', profile: { display_name: 'A' } }, { id: 'U2', profile: { display_name: 'B' } }] }))
    await call('POST', '/api/slack/refresh', 'boss')
    const body = await settled()
    expect(body.report?.emailsMissing).toBe(true)
    expect(body.report?.slackWithoutMembership).toEqual([])
    expect(body.report?.membersWithoutSlack).toEqual([])
  })
})

describe('startSlackJob', () => {
  const warnings = async (mailDomain: string | undefined): Promise<string[]> => {
    const before = process.env['ORG_MAIL_DOMAIN']
    if (mailDomain === undefined) delete process.env['ORG_MAIL_DOMAIN']
    else process.env['ORG_MAIL_DOMAIN'] = mailDomain
    enable()
    const warn = spyOn(logger, 'warn').mockImplementation(() => undefined)
    try {
      const timer = startSlackJob()
      if (timer) clearInterval(timer)
      await refreshSlack()
      return warn.mock.calls.map((c) => String(c[0]))
    } finally {
      warn.mockRestore()
      if (before === undefined) delete process.env['ORG_MAIL_DOMAIN']
      else process.env['ORG_MAIL_DOMAIN'] = before
      resetConfig()
    }
  }

  test('warns once when ORG_MAIL_DOMAIN is not set', async () => {
    expect((await warnings(undefined)).filter((m) => m.includes('ORG_MAIL_DOMAIN'))).toHaveLength(1)
  })

  test('is quiet with a mail domain', async () => {
    expect(await warnings('example.org')).toEqual([])
  })
})
