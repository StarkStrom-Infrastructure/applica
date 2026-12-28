// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { isValidPhone, normalisePhone, normalisePhoneNumber } from '../phone'
import { UpdateMember } from '../../models/member'

/**
 * Synthetic numbers only. 0151 2345678 and friends are formats, not people.
 */

describe('isValidPhone', () => {
  test('is what the member schema accepts', () => {
    for (const value of ['+49 151 2345678', '+4915123456789', '+1 (555) 123-4567', '0151 2345678', '+49 151/2345678', '+49 12']) {
      expect(UpdateMember.safeParse({ phoneMobile: value }).success).toBe(isValidPhone(value))
    }
  })
})

describe('normalisePhone converts what is unambiguous', () => {
  const converts: [string, string, string][] = [
    // leading 0 -> +49, with every separator old records have
    ['0151 2345678', '+491512345678', 'national-0'],
    ['01512345678', '+491512345678', 'national-0'],
    ['0151/2345678', '+491512345678', 'national-0'],
    ['0151-234 56 78', '+491512345678', 'national-0'],
    ['0151.2345678', '+491512345678', 'national-0'],
    ['(089) 123456', '+4989123456', 'national-0'],
    ['(0)89 1234567', '+49891234567', 'national-0'],
    ['089 / 12 34 56', '+4989123456', 'national-0'],
    ['0151 2345678', '+491512345678', 'national-0'],
    ['  0151 2345678  ', '+491512345678', 'national-0'],
    // 00<cc> -> +<cc>
    ['0049 151 2345678', '+491512345678', 'international-00'],
    ['0049 (0)151 2345678', '+491512345678', 'international-00'],
    ['0049 0151 2345678', '+491512345678', 'international-00'],
    ['0041 44 123 45 67', '+41441234567', 'international-00'],
    ['0043/1/2345678', '+4312345678', 'international-00'],
    // a German mobile number without its 0
    ['151 23456789', '+4915123456789', 'mobile-without-0'],
    ['1512345678', '+491512345678', 'mobile-without-0'],
    ['176 12345678', '+4917612345678', 'mobile-without-0'],
    ['160 1234567', '+491601234567', 'mobile-without-0'],
    // 49 without the +
    ['49 151 2345678', '+491512345678', 'country-code-without-plus'],
    ['49 176 12345678', '+4917612345678', 'country-code-without-plus'],
    // a country code, but separators the validator refuses
    ['+49 151/2345678', '+491512345678', 'separators'],
    ['+49.89.123456', '+4989123456', 'separators'],
    ['+41 44 123.45.67', '+41441234567', 'separators'],
    ['+49 / (0)89 123456', '+4989123456', 'separators'],
    ['+49/0151/2345678', '+491512345678', 'trunk-zero'],
    ['+49049/151/2345678', '+491512345678', 'import-mangled'],
    ['0049 089 123456', '+4989123456', 'international-00'],
    // accepted by the validator, but +49 followed by 0 is never a German number
    ['+49 (0)89 123456', '+4989123456', 'trunk-zero'],
    ['+44 (0)20 1234 5678', '+442012345678', 'trunk-zero'],
    ['+49(0)151-2345678', '+491512345678', 'trunk-zero'],
    ['+49 0151 2345678', '+491512345678', 'trunk-zero'],
    // what the old import made of 0049 151 …
    ['+49049 151 2345678', '+491512345678', 'import-mangled'],
    ['+49049 176 12345678', '+4917612345678', 'import-mangled'],
  ]

  test.each(converts)('%p -> %p (%s)', (input, expected, pattern) => {
    const result = normalisePhone(input)
    expect(result).toEqual({ value: expected, pattern: pattern as never, changed: true })
    expect(isValidPhone(result.value)).toBe(true)
    // converting twice changes nothing more
    expect(normalisePhone(result.value)).toMatchObject({ value: expected, changed: false, pattern: 'valid' })
  })
})

describe('normalisePhone leaves alone what it cannot convert safely', () => {
  const unchanged: [string, string][] = [
    // already valid, kept as written
    ['+49 151 2345678', 'valid'],
    ['+4915123456789', 'valid'],
    ['+44 20 1234 5678', 'valid'],
    ['+1 (555) 123-4567', 'valid'],
    ['+43 1 2345678', 'valid'],
    // +490 that isn't a mobile number: +49 089 … or the old import's
    // version of 0041 44 … (+49041 44 …)? Valid, so it doesn't block an edit
    ['+49 089 123456', 'valid'],
    ['+49041 44 123 45 67', 'valid'],
    // no 0, not a mobile number: a Munich number without 0, or a local one?
    ['89 1234567', 'unconvertible'],
    ['30 12345678', 'unconvertible'],
    ['1234567', 'unconvertible'],
    // mobile prefix, but the length doesn't fit
    ['151 234567', 'unconvertible'],
    ['151 234567890', 'unconvertible'],
    ['49 89 1234567', 'unconvertible'],
    // too short once converted
    ['0123', 'unconvertible'],
    ['0049 12', 'unconvertible'],
    ['+49 1234', 'unconvertible'],
    // two numbers run together - more than 15 digits
    ['0151 2345678 / 089 123456', 'unconvertible'],
    // anything with words or other characters
    ['0151 2345678 (work)', 'unconvertible'],
    ['0151 2345678, 089 123456', 'unconvertible'],
    ['0151 2345678 ext. 12', 'unconvertible'],
    ['tel: 0151 2345678', 'unconvertible'],
    ['none', 'unconvertible'],
    ['-', 'unconvertible'],
    ['++49 151 2345678', 'unconvertible'],
    ['000 151 2345678', 'unconvertible'],
    // the same, but with a separator the validator refuses
    ['+49 089/123456', 'unconvertible'],
    ['+49041/44/1234567', 'unconvertible'],
    // empty
    ['', 'empty'],
    ['   ', 'empty'],
  ]

  test.each(unchanged)('%p stays (%s)', (input, pattern) => {
    expect(normalisePhone(input)).toEqual({ value: input, pattern: pattern as never, changed: false })
    expect(normalisePhoneNumber(input)).toBe(input)
  })
})
