// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { isSecretParam, redactUrl } from '../redactUrl'

// Obviously fake, and low in entropy so secret scanners don't flag it
const TOKEN = 'not-a-real-token'

describe('redactUrl', () => {
  // The confirmation link of a membership application
  test('the confirmation token is masked, the path stays', () => {
    const url = `https://portal.example.org/api/membership-applications/confirm?token=${TOKEN}`

    expect(redactUrl(url)).toBe('https://portal.example.org/api/membership-applications/confirm?token=[redacted]')
  })

  test('the OIDC callback loses code and state, keeps the issuer', () => {
    const url = 'https://portal.example.org/api/auth/oidc/callback?code=abc123&state=xyz789&iss=https%3A%2F%2Fidp.example.org'

    const out = redactUrl(url)
    expect(out).not.toContain('abc123')
    expect(out).not.toContain('xyz789')
    expect(out).toBe('https://portal.example.org/api/auth/oidc/callback?code=[redacted]&state=[redacted]&iss=https%3A%2F%2Fidp.example.org')
  })

  test('other parameters stay as they were', () => {
    const url = 'https://portal.example.org/api/members?search=Muster&limit=50&isActive=true'

    expect(redactUrl(url)).toBe(url)
  })

  test('only the secret one in a mixed query', () => {
    expect(redactUrl('/x?status=pending&token=abc&limit=5')).toBe('/x?status=pending&token=[redacted]&limit=5')
  })

  test('names are matched whatever their casing and spelling', () => {
    const out = redactUrl('/x?Token=a1&ACCESS_TOKEN=a2&captchaToken=a3&client-secret=a4&api_key=a5&newPassword=a6&Code=a7')

    for (const value of ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']) {
      expect(out).not.toContain(value)
    }
  })

  test('percent-encoded names are caught too', () => {
    expect(redactUrl('/x?%74oken=abc')).toBe('/x?%74oken=[redacted]')
  })

  test('tokens in the fragment are masked', () => {
    expect(redactUrl('https://a.example/cb#access_token=abc&id_token=def&expires_in=300'))
      .toBe('https://a.example/cb#access_token=[redacted]&id_token=[redacted]&expires_in=300')
  })

  test('a URL quoted inside a message is masked and the message stays', () => {
    const message = `fetch failed: GET https://a.example/x?token=${TOKEN} returned 500`

    expect(redactUrl(message)).toBe('fetch failed: GET https://a.example/x?token=[redacted] returned 500')
  })

  test('a bare query string is handled as well', () => {
    expect(redactUrl('grant_type=authorization_code&code=abc')).toBe('grant_type=authorization_code&code=[redacted]')
  })

  test('an empty value and a text without parameters are left alone', () => {
    expect(redactUrl('/x?token=&a=1')).toBe('/x?token=&a=1')
    expect(redactUrl('/api/members/42')).toBe('/api/members/42')
  })

  test('masking twice changes nothing', () => {
    const once = redactUrl(`/x?token=${TOKEN}&state=s`)

    expect(redactUrl(once)).toBe(once)
  })
})

describe('isSecretParam', () => {
  test('known secrets', () => {
    for (const name of ['token', 'code', 'state', 'session_state', 'nonce', 'code_verifier', 'password', 'jwt', 'refresh_token', 'confirmationToken']) {
      expect(isSecretParam(name)).toBe(true)
    }
  })

  test('ordinary parameters', () => {
    for (const name of ['status', 'search', 'limit', 'uid', 'mail', 'error', 'iss', 'render', 'membershipType']) {
      expect(isSecretParam(name)).toBe(false)
    }
  })
})
