// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, afterEach } from 'bun:test'
import { resetConfig } from '../../config'
import { clientIp, trustProxy } from '../clientIp'
import type { Context } from 'hono'

/** Just enough of a Context for the header lookups */
function contextWith(headers: Record<string, string>): Context {
  return {
    req: { header: (name: string): string | undefined => headers[name.toLowerCase()] },
  } as unknown as Context
}

afterEach(() => {
  delete process.env['TRUST_PROXY']
  resetConfig()
})

describe('trustProxy', () => {
  test('is off unless it is asked for (false and unset are off)', () => {
    expect(trustProxy()).toBe(false)
    process.env['TRUST_PROXY'] = 'false'
    resetConfig()
    expect(trustProxy()).toBe(false)
    process.env['TRUST_PROXY'] = 'true'
    resetConfig()
    expect(trustProxy()).toBe(true)
  })
})

describe('clientIp without a trusted proxy', () => {
  // The header is free for anyone to set, so it must not steer the per-IP
  // limits
  test('X-Forwarded-For is ignored', () => {
    const ip = clientIp(contextWith({ 'x-forwarded-for': '1.2.3.4' }))
    expect(ip).not.toBe('1.2.3.4')
  })

  test('X-Real-IP and CF-Connecting-IP are ignored as well', () => {
    expect(clientIp(contextWith({ 'x-real-ip': '1.2.3.4' }))).not.toBe('1.2.3.4')
    expect(clientIp(contextWith({ 'cf-connecting-ip': '1.2.3.4' }))).not.toBe('1.2.3.4')
  })
})

describe('clientIp behind a trusted proxy', () => {
  test('takes the last entry, the one the proxy appended', () => {
    process.env['TRUST_PROXY'] = 'true'
    resetConfig()
    // Everything before it was supplied by the caller and can be invented
    const ip = clientIp(contextWith({ 'x-forwarded-for': '9.9.9.9, 203.0.113.7' }))
    expect(ip).toBe('203.0.113.7')
  })

  test('copes with a single entry and with stray spaces', () => {
    process.env['TRUST_PROXY'] = 'true'
    resetConfig()
    expect(clientIp(contextWith({ 'x-forwarded-for': '203.0.113.7' }))).toBe('203.0.113.7')
    expect(clientIp(contextWith({ 'x-forwarded-for': '  203.0.113.7  ' }))).toBe('203.0.113.7')
  })

  test('falls back to X-Real-IP when there is no chain', () => {
    process.env['TRUST_PROXY'] = 'true'
    resetConfig()
    expect(clientIp(contextWith({ 'x-real-ip': '203.0.113.7' }))).toBe('203.0.113.7')
  })
})

describe('IPv4 mapped into IPv6', () => {
  // A dual-stack socket reports ::ffff:192.0.2.1; CrowdSec and fail2ban
  // want the plain form
  test('is normalised', () => {
    process.env['TRUST_PROXY'] = 'true'
    resetConfig()
    expect(clientIp(contextWith({ 'x-forwarded-for': '::ffff:192.0.2.1' }))).toBe('192.0.2.1')
  })

  test('a real IPv6 address is left alone', () => {
    process.env['TRUST_PROXY'] = 'true'
    resetConfig()
    expect(clientIp(contextWith({ 'x-forwarded-for': '2001:db8::1' }))).toBe('2001:db8::1')
  })
})
