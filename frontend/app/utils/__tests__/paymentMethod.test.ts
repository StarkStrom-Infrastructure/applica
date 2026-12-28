// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { parsePaymentMethod } from '../paymentMethod'

describe('parsePaymentMethod', () => {
  test('an empty or missing column is direct debit', () => {
    expect(parsePaymentMethod('')).toBe('direct_debit')
    expect(parsePaymentMethod(undefined)).toBe('direct_debit')
    expect(parsePaymentMethod(null)).toBe('direct_debit')
  })

  test('reads what the export writes', () => {
    expect(parsePaymentMethod('direct_debit')).toBe('direct_debit')
    expect(parsePaymentMethod('transfer')).toBe('transfer')
  })

  test('reads the German words, in any case and with spaces', () => {
    expect(parsePaymentMethod(' Lastschrift ')).toBe('direct_debit')
    expect(parsePaymentMethod('Überweisung')).toBe('transfer')
    expect(parsePaymentMethod('ueberweisung')).toBe('transfer')
  })

  test('anything else is refused, not guessed', () => {
    expect(parsePaymentMethod('bar')).toBeNull()
    expect(parsePaymentMethod('true')).toBeNull()
  })
})
