// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { resetConfig } from '../../config'

// The replay store is the database; here a stand-in that keeps the inserted hashes in a set.
// Imported modules read DATABASE_URL at load time; nothing connects to it.
const setDbUrl = process.env['DATABASE_URL'] === undefined
if (setDbUrl) process.env['DATABASE_URL'] = 'postgres://test@127.0.0.1:1/test'
const used = new Set<string>()
const insertStub = {
  values: (row: { hash: string }) => ({
    onConflictDoNothing: () => ({
      returning: async (): Promise<unknown[]> => {
        if (used.has(row.hash)) return []
        used.add(row.hash)
        return [{ hash: row.hash }]
      },
    }),
  }),
}
const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({ insert: () => insertStub })

const { altchaHmacKey, createAltchaChallenge, verifyCaptcha } = await import('../captcha')
const { solveChallenge } = await import('altcha-lib')
const { deriveKey } = await import('altcha-lib/algorithms/pbkdf2')

const saved: Record<string, string | undefined> = {}
const keys = ['CAPTCHA_PROVIDER', 'CAPTCHA_HMAC_KEY', 'DATA_ENCRYPTION_KEY', 'CAPTCHA_ALTCHA_COST']

beforeAll(() => {
  for (const k of keys) saved[k] = process.env[k]
  process.env['CAPTCHA_PROVIDER'] = 'altcha'
  resetConfig()
  process.env['CAPTCHA_HMAC_KEY'] = 'captcha-test-key'
  resetConfig()
  process.env['CAPTCHA_ALTCHA_COST'] = '10'
  resetConfig()
})

afterAll(() => {
  restoreDb()
  if (setDbUrl) delete process.env['DATABASE_URL']
  for (const k of keys) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  resetConfig()
})

async function solvedToken(): Promise<string> {
  const challenge = await createAltchaChallenge()
  const solution = await solveChallenge({ challenge, deriveKey })
  return Buffer.from(JSON.stringify({ challenge, solution })).toString('base64')
}

describe('altcha replay', () => {
  test('a solved challenge works once, the second submission is refused', async () => {
    const token = await solvedToken()
    expect(await verifyCaptcha(token)).toBe(true)
    expect(await verifyCaptcha(token)).toBe(false)
  })

  test('a different solved challenge is accepted independently', async () => {
    expect(await verifyCaptcha(await solvedToken())).toBe(true)
    expect(await verifyCaptcha(await solvedToken())).toBe(true)
  })

  test('garbage is refused', async () => {
    expect(await verifyCaptcha('not-base64-json')).toBe(false)
    expect(await verifyCaptcha(undefined)).toBe(false)
  })
})

describe('altchaHmacKey', () => {
  test('an explicit CAPTCHA_HMAC_KEY is used as it is', () => {
    expect(altchaHmacKey()).toBe('captcha-test-key')
  })

  test('the fallback is derived from DATA_ENCRYPTION_KEY, never the key itself', () => {
    delete process.env['CAPTCHA_HMAC_KEY']
    resetConfig()
    process.env['DATA_ENCRYPTION_KEY'] = 'raw-data-key'
    resetConfig()
    const derived = altchaHmacKey()
    expect(derived).not.toBe('raw-data-key')
    expect(derived).toBe(altchaHmacKey())
    expect(derived).toMatch(/^[0-9a-f]{64}$/)
    process.env['CAPTCHA_HMAC_KEY'] = 'captcha-test-key'
    resetConfig()
  })

  test('no key at all is an error', () => {
    delete process.env['CAPTCHA_HMAC_KEY']
    resetConfig()
    delete process.env['DATA_ENCRYPTION_KEY']
    resetConfig()
    expect(() => altchaHmacKey()).toThrow()
    process.env['CAPTCHA_HMAC_KEY'] = 'captcha-test-key'
    resetConfig()
  })
})
