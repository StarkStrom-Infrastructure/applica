// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { sign } from 'hono/jwt'

/**
 * Issuer and audience of the login tokens, set on signing and checked on
 * verifying, so a token signed with the same secret for something else is
 * not accepted here.
 */
export const JWT_ISSUER = 'applica'
export const JWT_AUDIENCE = 'applica-portal'

/** Shortest JWT_SECRET accepted at startup (bytes) */
export const JWT_SECRET_MIN_BYTES = 32

export const jwtVerification = { iss: JWT_ISSUER, aud: JWT_AUDIENCE }

export function signToken(payload: Record<string, unknown>, secret: string): Promise<string> {
  return sign({ ...payload, iss: JWT_ISSUER, aud: JWT_AUDIENCE }, secret)
}

/** Null when the secret is fine, otherwise what is wrong with it */
export function jwtSecretProblem(secret: string): string | null {
  return Buffer.byteLength(secret) < JWT_SECRET_MIN_BYTES
    ? `JWT_SECRET must be at least ${JWT_SECRET_MIN_BYTES} bytes (generate one with: openssl rand -base64 48)`
    : null
}
