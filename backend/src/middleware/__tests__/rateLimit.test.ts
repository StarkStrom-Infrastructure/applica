// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { resetConfig } from '../../config'

for (const [key, value] of Object.entries({
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  TRUST_PROXY: 'true',
})) {
  process.env[key] ??= value
}
resetConfig()

const { rateLimit, windowBudget } = await import('../rateLimit')
const { rateLimitKey } = await import('../../common/trustedNetworks')

describe('rateLimitKey', () => {
  test('IPv4 counts alone, IPv6 by its /64', () => {
    expect(rateLimitKey('203.0.113.7')).toBe('203.0.113.7')
    expect(rateLimitKey('2001:db8:1:2::1')).toBe(rateLimitKey('2001:0DB8:0001:0002:ffff:ffff:ffff:ffff'))
    expect(rateLimitKey('2001:db8:1:2::1')).not.toBe(rateLimitKey('2001:db8:1:3::1'))
    expect(rateLimitKey('fe80::1%eth0')).toBe(rateLimitKey('fe80::2'))
  })
  test('IPv4 written as IPv6 is still one address; anything else stays as it is', () => {
    expect(rateLimitKey('::ffff:c000:0201')).toBe('192.0.2.1')
    expect(rateLimitKey('unknown')).toBe('unknown')
  })
})

test('changing the address within a /64 does not get a new allowance', async () => {
  const app = new Hono().use('*', rateLimit({ max: 2 })).get('/', (c) => c.text('ok'))
  const get = async (ip: string): Promise<number> => (await app.request('/', { headers: { 'x-forwarded-for': ip } })).status
  expect([await get('2001:db8::1'), await get('2001:db8::2'), await get('2001:db8::3')]).toEqual([200, 200, 429])
  expect(await get('2001:db8:0:1::1')).toBe(200)
})

describe('windowBudget', () => {
  test('lets through up to the limit, then says how long to wait', () => {
    const budget = windowBudget(2, 60_000)
    expect([budget.take(), budget.take()]).toEqual([0, 0])
    expect(budget.take()).toBeGreaterThan(0)
  })
  test('opens again after the window, and 0 is off', async () => {
    const budget = windowBudget(1, 20)
    budget.take()
    await Bun.sleep(30)
    expect(budget.take()).toBe(0)
    const off = windowBudget(0, 60_000)
    expect([off.take(), off.take()]).toEqual([0, 0])
  })
})
