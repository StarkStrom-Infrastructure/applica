// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { resetConfig } from '../../config'

/**
 * An empty or malformed login body gets the same terse answer as wrong
 * credentials: no schema issues that tell the caller which rules apply.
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

const { app: auth } = await import('../auth')
const { Login } = await import('../../models/auth')

const post = (body: unknown) =>
  auth.request('/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

describe('POST /login validation', () => {
  test.each([
    [{ userName: '', password: '' }],
    [{}],
    [{ userName: 'ab' }],
  ])('rejects %j without naming the rules', async (body) => {
    const res = await post(body)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ message: 'Invalid username or password' })
  })

  test('short but non-empty values pass the schema', () => {
    expect(Login.safeParse({ userName: 'ab', password: 'x' }).success).toBe(true)
  })
})
