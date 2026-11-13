import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { resetConfig } from '../../config'

/** /api/public/settings: display values only, no login needed */
const secrets = {
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  LDAP_ADMIN_PASSWORD: 'ldap-pass-not-real',
  SMTP_PASS: 'smtp-pass-not-real',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
}
const env: Record<string, string> = {
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  SMTP_USER: 'u',
  SMTP_FROM_NAME: 'Test',
  SMTP_FROM_EMAIL: 'noreply@example.org',
  SMTP_REPLY_TO: 'board@example.org',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  ORG_NAME: 'Beispielverein e.V.',
  ORG_SHORT_NAME: 'Beispiel',
  ORG_ADDRESS: 'Musterstraße 1, 12345 Musterstadt',
  ORG_MAIL_DOMAIN: 'example.org',
  SEPA_CREDITOR_ID: 'DE98ZZZ09999999999',
  STATUTES_URL: 'https://example.org/satzung.pdf',
  ...secrets,
}
const saved: Record<string, string | undefined> = {}
for (const [k, v] of Object.entries(env)) {
  saved[k] = process.env[k]
  process.env[k] = v
}
resetConfig()
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  resetConfig()
})

const { app: settingsApp } = await import('../publicSettings')
const app = new Hono().basePath('/api').route('/', settingsApp)

beforeEach(() => resetConfig())

describe('GET /api/public/settings', () => {
  test('returns the display values, unauthenticated and cacheable', async () => {
    const res = await app.request('/api/public/settings')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('public')
    expect(await res.json()).toEqual({
      appName: 'Applica',
      orgName: 'Beispielverein e.V.',
      orgShortName: 'Beispiel',
      orgAddress: 'Musterstraße 1, 12345 Musterstadt',
      orgMailDomain: 'example.org',
      creditorId: 'DE98ZZZ09999999999',
      creditorName: 'Beispielverein e.V.',
      mandatePrefix: 'BEISPIEL',
      statutesUrl: 'https://example.org/satzung.pdf',
    })
  })

  test('carries no secrets', async () => {
    const body = await (await app.request('/api/public/settings')).text()
    for (const secret of Object.values(secrets)) expect(body).not.toContain(secret)
    expect(Object.keys(JSON.parse(body)).sort()).toEqual(
      ['appName', 'creditorId', 'creditorName', 'mandatePrefix', 'orgAddress', 'orgMailDomain', 'orgName', 'orgShortName', 'statutesUrl']
    )
  })

  test('unset optional values are null', async () => {
    const keys = ['ORG_ADDRESS', 'ORG_MAIL_DOMAIN', 'SEPA_CREDITOR_ID', 'STATUTES_URL']
    const before = keys.map((k) => process.env[k])
    for (const k of keys) delete process.env[k]
    try {
      const json = await (await app.request('/api/public/settings')).json()
      expect(json).toMatchObject({ orgAddress: null, orgMailDomain: null, creditorId: null, statutesUrl: null })
    } finally {
      keys.forEach((k, i) => (process.env[k] = before[i] as string))
    }
  })
})
