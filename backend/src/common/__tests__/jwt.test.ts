// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { sign, verify } from 'hono/jwt'
import { JWT_AUDIENCE, JWT_ISSUER, jwtSecretProblem, signToken } from '../jwt'

const SECRET = 'a-test-secret-of-at-least-32-bytes!!'

describe('signToken', () => {
  test('sets issuer and audience', async () => {
    const payload = await verify(await signToken({ sub: 'u' }, SECRET), SECRET, 'HS256')
    expect(payload['iss']).toBe(JWT_ISSUER)
    expect(payload['aud']).toBe(JWT_AUDIENCE)
    expect(payload['sub']).toBe('u')
  })

  test('verification with the expected iss/aud refuses tokens without them', async () => {
    const bare = await sign({ sub: 'u' }, SECRET)
    await expect(verify(bare, SECRET, { alg: 'HS256', iss: JWT_ISSUER, aud: JWT_AUDIENCE })).rejects.toThrow()
  })
})

describe('jwtSecretProblem', () => {
  test('refuses short secrets', () => {
    expect(jwtSecretProblem('short')).toContain('at least 32 bytes')
    expect(jwtSecretProblem('x'.repeat(31))).not.toBeNull()
  })

  test('accepts 32 bytes or more', () => {
    expect(jwtSecretProblem('x'.repeat(32))).toBeNull()
  })
})
