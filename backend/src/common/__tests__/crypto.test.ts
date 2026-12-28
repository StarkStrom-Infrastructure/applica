// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeAll } from 'bun:test'

// A key has to exist before the module reads it
beforeAll(() => {
  process.env['DATA_ENCRYPTION_KEY'] = Buffer.alloc(32, 7).toString('base64')
})

const { encrypt, decrypt, decryptSafe, maskIban, generateToken, hashToken, tokenMatches, assertEncryptionKey, fingerprint } =
  await import('../crypto')

describe('encrypt / decrypt', () => {
  test('a value survives the round trip', () => {
    expect(decrypt(encrypt('DE89370400440532013000'))).toBe('DE89370400440532013000')
  })

  test('the same value encrypts differently every time', () => {
    // A fresh IV per call, otherwise equal IBANs would be recognisable as equal
    expect(encrypt('DE89370400440532013000')).not.toBe(encrypt('DE89370400440532013000'))
  })

  test('umlauts and an empty string survive', () => {
    expect(decrypt(encrypt('Müller-Lüdenscheidt'))).toBe('Müller-Lüdenscheidt')
    expect(decrypt(encrypt(''))).toBe('')
  })

  test('a tampered ciphertext is refused, not silently returned', () => {
    const sealed = encrypt('DE89370400440532013000')
    const [iv, body, tag] = sealed.split(':')
    const flipped = Buffer.from(body!, 'base64')
    flipped[0] = flipped[0]! ^ 0xff
    expect(() => decrypt(`${iv}:${flipped.toString('base64')}:${tag}`)).toThrow()
  })

  test('decryptSafe returns null instead of throwing', () => {
    expect(decryptSafe('not encrypted at all')).toBeNull()
    expect(decryptSafe(null)).toBeNull()
    expect(decryptSafe(encrypt('DE89'))).toBe('DE89')
  })
})

describe('maskIban', () => {
  test('keeps the country, the check digits and the last four', () => {
    expect(maskIban('DE89370400440532013000')).toBe('DE89**************3000')
  })

  test('keeps the length, so nothing can be inferred from it', () => {
    const masked = maskIban('NL91ABNA0417164300')
    expect(masked).toHaveLength('NL91ABNA0417164300'.length)
  })

  test('nothing in, nothing out', () => {
    expect(maskIban(null)).toBeNull()
    expect(maskIban('')).toBeNull()
  })
})

describe('confirmation tokens', () => {
  test('a token is long enough to be worth guessing at', () => {
    expect(generateToken().length).toBeGreaterThanOrEqual(32)
  })

  test('two tokens differ', () => {
    expect(generateToken()).not.toBe(generateToken())
  })

  test('the hash matches its token and nothing else', () => {
    const token = generateToken()
    expect(tokenMatches(token, hashToken(token))).toBe(true)
    expect(tokenMatches(generateToken(), hashToken(token))).toBe(false)
  })

  test('a hash of the wrong length does not throw', () => {
    // timingSafeEqual refuses buffers of differing length
    expect(tokenMatches(generateToken(), 'short')).toBe(false)
  })
})

describe('assertEncryptionKey', () => {
  test('accepts a 32 byte key', () => {
    expect(() => assertEncryptionKey()).not.toThrow()
  })
})

describe('fingerprint', () => {
  test('the same account typed with spaces or in lower case is not a new account', () => {
    expect(fingerprint('de89 3704 0044 0532 0130 00')).toBe(fingerprint('DE89370400440532013000'))
    expect(fingerprint('DE02120300000000202051')).not.toBe(fingerprint('DE89370400440532013000'))
  })
})

describe('authentication tag', () => {
  test('a shortened tag is refused', () => {
    const [iv, data, tag] = encrypt('DE89370400440532013000').split(':') as [string, string, string]
    const short = Buffer.from(tag, 'base64').subarray(0, 4).toString('base64')
    expect(() => decrypt(`${iv}:${data}:${short}`)).toThrow()
  })
})
