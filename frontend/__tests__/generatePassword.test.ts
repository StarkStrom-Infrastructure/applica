// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { generatePassword } from '../app/utils/generatePassword'

describe('generatePassword', () => {
  test('default length 20, unambiguous characters only', () => {
    const p = generatePassword()
    expect(p).toHaveLength(20)
    expect(p).toMatch(/^[a-km-zA-HJ-NP-Z2-9]+$/)
  })
  test('honours the length and differs between calls', () => {
    expect(generatePassword(32)).toHaveLength(32)
    expect(generatePassword()).not.toBe(generatePassword())
  })
})
