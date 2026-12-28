// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { isUniqueViolation } from '../errors'

describe('isUniqueViolation', () => {
  test('finds the code on the error or down the cause chain', () => {
    expect(isUniqueViolation({ code: '23505' })).toBe(true)
    expect(isUniqueViolation(new Error('x', { cause: { code: '23505' } }))).toBe(true)
    expect(isUniqueViolation(new Error('y', { cause: new Error('x', { cause: { code: '23505' } }) }))).toBe(true)
  })
  test('other errors are not unique violations', () => {
    expect(isUniqueViolation({ code: '23503' })).toBe(false)
    expect(isUniqueViolation(new Error('x'))).toBe(false)
    expect(isUniqueViolation(null)).toBe(false)
  })
})
