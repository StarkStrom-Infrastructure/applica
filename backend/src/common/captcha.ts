// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { createHmac } from 'node:crypto'
import { createChallenge, randomInt, verifySolution } from 'altcha-lib'
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2'
import type { Challenge, Solution } from 'altcha-lib/types'
import { logger } from './logger'
import { consumeChallenge } from './captchaReplay'
import { getConfig } from '../config'

/**
 * A captcha in front of the public membership application form, on top of
 * the honeypot and the rate limit that are already there.
 *
 * Two providers, because they trade off differently:
 *
 * - `altcha` runs entirely on our own servers. The browser solves a small
 *   proof-of-work, nothing is loaded from a third party and no personal data
 *   leaves the club - so it needs no mention in the privacy declaration and
 *   no consent. It stops scripted mass submissions; it does not stop someone
 *   paying humans to fill in forms.
 * - `turnstile` is Cloudflare's, harder to defeat, but it loads a script from
 *   Cloudflare and sends the visitor's IP address there. That belongs in the
 *   privacy declaration before it is switched on.
 *
 * Default is `none`, so an existing deployment keeps working unchanged.
 */

export type CaptchaProvider = 'none' | 'altcha' | 'turnstile'

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

/**
 * How long a challenge stays acceptable. The widget fetches it when the form
 * opens and the form is not refreshed, so this has to cover filling it in.
 * Each solved challenge works once (captchaReplay.ts).
 */
export const CHALLENGE_MAX_AGE_MS = 30 * 60 * 1000

export function captchaProvider(): CaptchaProvider {
  return getConfig().captcha.provider
}

export function captchaEnabled(): boolean {
  return captchaProvider() !== 'none'
}

/**
 * The Altcha HMAC key signs the challenges, so a solution can be checked
 * without storing anything. It may be any secret. The data encryption key is
 * the fallback so there is one less thing to set up and back up; a separate
 * key is derived from it, so the key that protects bank details is never
 * used as a signing key itself.
 */
export function altchaHmacKey(): string {
  const explicit = getConfig().captcha.hmacKey
  if (explicit) {
    return explicit
  }

  const fallback = getConfig().dataEncryptionKey
  if (!fallback) {
    throw new Error('CAPTCHA_PROVIDER=altcha needs CAPTCHA_HMAC_KEY (or DATA_ENCRYPTION_KEY)')
  }

  return createHmac('sha256', fallback).update('applica:captcha-altcha-hmac:v1').digest('hex')
}

function turnstileSecret(): string {
  const secret = getConfig().captcha.turnstileSecretKey

  if (!secret) {
    throw new Error('CAPTCHA_PROVIDER=turnstile needs TURNSTILE_SECRET_KEY')
  }

  return secret
}

/** What the public form needs to render the widget - no secrets in here */
export type PublicCaptchaConfig =
  | { provider: 'none' }
  | { provider: 'altcha'; challengeUrl: string }
  | { provider: 'turnstile'; siteKey: string }

export function publicCaptchaConfig(challengeUrl: string): PublicCaptchaConfig {
  switch (captchaProvider()) {
    case 'altcha':
      return { provider: 'altcha', challengeUrl }
    case 'turnstile':
      return { provider: 'turnstile', siteKey: getConfig().captcha.turnstileSiteKey ?? '' }
    default:
      return { provider: 'none' }
  }
}

/**
 * PBKDF2 is the one key derivation the browser does natively - argon2id and
 * scrypt would need an extra wasm bundle in the widget for no real gain here.
 */
const ALGORITHM = 'PBKDF2/SHA-256'

/**
 * How much work the browser has to do. The client brute-forces counter values
 * until the derived key matches the one we signed, so the effort is roughly
 * `counter x cost` key derivations. These values land at about two seconds on
 * an ordinary laptop and a few on an old phone - enough to make mass
 * submissions expensive, little enough that nobody notices while filling in
 * the rest of the form.
 */
function cost(): number {
  return getConfig().captcha.altchaCost
}

/**
 * A fresh Altcha challenge. Signed with our key and carrying an expiry, so
 * nothing about it has to be remembered server-side.
 */
export async function createAltchaChallenge(): Promise<Challenge> {
  return createChallenge({
    algorithm: ALGORITHM,
    cost: cost(),
    counter: randomInt(5_000, 10_000),
    deriveKey,
    expiresAt: new Date(Date.now() + CHALLENGE_MAX_AGE_MS),
    hmacSignatureSecret: altchaHmacKey(),
    hmacKeySignatureSecret: altchaHmacKey(),
  })
}

/**
 * The widget submits base64 JSON holding the challenge it was given and the
 * solution it found. The challenge's own signature is what makes trusting it
 * safe: it was signed by us and carries the expiry.
 */
function decodeAltchaPayload(token: string): { challenge: Challenge; solution: Solution } {
  const decoded = JSON.parse(Buffer.from(token, 'base64').toString('utf8')) as {
    challenge?: Challenge
    solution?: Solution
  }

  if (!decoded.challenge || !decoded.solution) {
    throw new Error('Altcha payload has no challenge or solution')
  }

  return { challenge: decoded.challenge, solution: decoded.solution }
}

async function verifyTurnstile(token: string, ip?: string): Promise<boolean> {
  const body = new FormData()
  body.append('secret', turnstileSecret())
  body.append('response', token)
  if (ip) {
    body.append('remoteip', ip)
  }

  const response = await fetch(TURNSTILE_VERIFY_URL, { method: 'POST', body })
  const result = (await response.json()) as { success?: boolean; 'error-codes'?: string[] }

  if (!result.success) {
    logger.warn('Turnstile rejected a submission', { errors: result['error-codes'] })
    return false
  }

  return true
}

/**
 * Checks the token a form sent along. Returns true when no captcha is
 * configured, so callers need no branch of their own.
 *
 * A provider that cannot be reached counts as a failure: better a visitor who
 * has to try again than an open door.
 */
export async function verifyCaptcha(token: string | undefined, ip?: string): Promise<boolean> {
  const provider = captchaProvider()

  if (provider === 'none') {
    return true
  }

  if (!token) {
    logger.warn('Captcha missing on a submission', { provider })
    return false
  }

  try {
    if (provider === 'altcha') {
      const { challenge, solution } = decodeAltchaPayload(token)
      // Checks the signature, the expiry and the solution in one go
      const result = await verifySolution({
        challenge,
        deriveKey,
        hmacSignatureSecret: altchaHmacKey(),
        hmacKeySignatureSecret: altchaHmacKey(),
        solution,
      })

      if (!result.verified) {
        logger.warn('Altcha rejected a submission', {
          expired: result.expired,
          invalidSignature: result.invalidSignature,
          invalidSolution: result.invalidSolution,
        })
        return false
      }

      // One solved challenge, one submission
      const fresh = await consumeChallenge(
        challenge.signature ?? JSON.stringify(challenge.parameters),
        new Date(Date.now() + CHALLENGE_MAX_AGE_MS + 60_000)
      )
      if (!fresh) {
        logger.warn('Altcha challenge was used before')
        return false
      }

      return true
    }

    return await verifyTurnstile(token, ip)
  } catch (err) {
    logger.error('Captcha verification failed', { provider, err: String(err) })
    return false
  }
}
