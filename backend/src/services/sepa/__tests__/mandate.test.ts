// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { mandateReference } from '../mandate'

describe('mandateReference', () => {
  test('matches the frontend export convention (prefix + number)', () => {
    expect(mandateReference('EXAMPLECLUB', '1234')).toBe('EXAMPLECLUB1234')
    expect(mandateReference('EXAMPLECLUB', 42)).toBe('EXAMPLECLUB42')
  })
  test('rejects references that are too long or use other characters', () => {
    expect(() => mandateReference('EXAMPLECLUB', 'x'.repeat(30))).toThrow(RangeError)
    expect(() => mandateReference('EXAMPLECLUB', '12 34')).toThrow(RangeError)
    expect(() => mandateReference('EXAMPLECLUB', 'Müller')).toThrow(RangeError)
  })
})
