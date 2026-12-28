// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual, createHash, createHmac, hkdfSync } from 'crypto'
import { logger } from './logger'
import { getConfig } from '../config'

/**
 * Encryption of personal data that is stored but rarely read - currently the
 * bank details of membership applications, which arrive over a public form.
 *
 * AES-256-GCM with a key from DATA_ENCRYPTION_KEY (32 bytes, base64).
 * Stored as `<iv>:<ciphertext>:<authTag>`, each base64, so the format is
 * recognizable and can be migrated later.
 */

const ALGORITHM = 'aes-256-gcm'
const IV_BYTES = 12 // GCM standard
const KEY_BYTES = 32

let cachedKey: Buffer | null = null

function getKey(): Buffer {
  if (cachedKey) {
    return cachedKey
  }

  const raw = getConfig().dataEncryptionKey
  if (!raw) {
    throw new Error(
      'DATA_ENCRYPTION_KEY is not set. Generate one with: openssl rand -base64 32'
    )
  }

  const key = Buffer.from(raw, 'base64')
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `DATA_ENCRYPTION_KEY must be ${KEY_BYTES} bytes (base64), got ${key.length}`
    )
  }

  cachedKey = key
  return key
}

/**
 * Checked at startup so a missing or malformed key fails loudly instead of
 * on the first application that comes in.
 */
export function assertEncryptionKey(): void {
  getKey()
}

let cachedFingerprintKey: Buffer | null = null

/**
 * Keyed fingerprint of a value (an IBAN) to notice that it changed without
 * storing it: HMAC-SHA256 under a subkey derived from DATA_ENCRYPTION_KEY with
 * HKDF (info 'applica:iban-fingerprint'), so the data key itself is never used
 * for two purposes. Spaces and case are ignored, so the same account typed
 * differently is not a change. Rotating the data key changes every fingerprint: open runs
 * then fail closed at export (cancel and notify again).
 * `asStored` keeps spaces and case: flags stored before 1.33.0 were made that way.
 */
export function fingerprint(value: string, asStored = false): string {
  cachedFingerprintKey ??= Buffer.from(hkdfSync('sha256', getKey(), Buffer.alloc(0), 'applica:iban-fingerprint', 32))
  return createHmac('sha256', cachedFingerprintKey).update(asStored ? value : value.replace(/\s+/g, '').toUpperCase()).digest('hex')
}

export function encrypt(plaintext: string): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGORITHM, getKey(), iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return [iv, ciphertext, cipher.getAuthTag()].map((b) => b.toString('base64')).join(':')
}

export function decrypt(value: string): string {
  const parts = value.split(':')
  if (parts.length !== 3) {
    throw new Error('Encrypted value has an unexpected format')
  }

  const [iv, ciphertext, authTag] = parts.map((p) => Buffer.from(p, 'base64'))
  // Without the length Node accepts a tag cut down to 4 bytes
  const decipher = createDecipheriv(ALGORITHM, getKey(), iv, { authTagLength: 16 })
  decipher.setAuthTag(authTag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}

/** Never throws - for views where a single unreadable value must not break the page */
export function decryptSafe(value: string | null): string | null {
  if (!value) {
    return null
  }

  try {
    return decrypt(value)
  } catch (err) {
    logger.error('Failed to decrypt value', { err: String(err) })
    return null
  }
}

/** "DE89 **** **** **** **** 00" - enough to recognize an account, not to use it */
export function maskIban(iban: string | null): string | null {
  if (!iban) {
    return null
  }

  const compact = iban.replace(/\s+/g, '')
  if (compact.length < 8) {
    return '*'.repeat(compact.length)
  }

  return `${compact.slice(0, 4)}${'*'.repeat(compact.length - 8)}${compact.slice(-4)}`
}

/**
 * Confirmation tokens are only stored as a hash, like a password: whoever
 * reads the database must not be able to confirm applications.
 */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function generateToken(): string {
  return randomBytes(32).toString('base64url')
}

export function tokenMatches(token: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashToken(token), 'hex')
  const expected = Buffer.from(expectedHash, 'hex')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
