// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import {
  addTargetBusinessDays,
  easterSunday,
  isTargetBusinessDay,
  nextTargetBusinessDay,
  parseIsoDate,
  toIsoDate,
} from '../targetCalendar'

describe('easterSunday', () => {
  test.each([
    [2024, '2024-03-31'],
    [2025, '2025-04-20'],
    [2026, '2026-04-05'],
    [2027, '2027-03-28'],
    [2028, '2028-04-16'],
  ])('%i', (year, expected) => {
    expect(toIsoDate(easterSunday(year))).toBe(expected)
  })
})

describe('isTargetBusinessDay', () => {
  test('weekends', () => {
    expect(isTargetBusinessDay('2027-01-16')).toBe(false)
    expect(isTargetBusinessDay('2027-01-17')).toBe(false)
    expect(isTargetBusinessDay('2027-01-18')).toBe(true)
  })
  test('fixed holidays', () => {
    for (const d of ['2027-01-01', '2027-05-01', '2026-12-25', '2026-12-26', '2028-01-01']) {
      expect(isTargetBusinessDay(d)).toBe(false)
    }
    // 2 Jan 2027 is a Saturday, 4 Jan Monday
    expect(isTargetBusinessDay('2027-01-04')).toBe(true)
    // 24 and 31 Dec and Whit Monday are TARGET days
    expect(isTargetBusinessDay('2026-12-24')).toBe(true)
    expect(isTargetBusinessDay('2026-12-31')).toBe(true)
    expect(isTargetBusinessDay('2027-05-17')).toBe(true)
  })
  test('Easter 2027 and 2028', () => {
    expect(isTargetBusinessDay('2027-03-25')).toBe(true)
    expect(isTargetBusinessDay('2027-03-26')).toBe(false)
    expect(isTargetBusinessDay('2027-03-29')).toBe(false)
    expect(isTargetBusinessDay('2027-03-30')).toBe(true)
    expect(isTargetBusinessDay('2028-04-14')).toBe(false)
    expect(isTargetBusinessDay('2028-04-17')).toBe(false)
    expect(isTargetBusinessDay('2028-04-18')).toBe(true)
  })
  test('rejects malformed dates', () => {
    expect(() => isTargetBusinessDay('2027-13-01')).toThrow(RangeError)
    expect(parseIsoDate('2027-02-29')).toBeNull()
    expect(parseIsoDate('2028-02-29')).not.toBeNull()
  })
})

describe('business day arithmetic', () => {
  test('nextTargetBusinessDay skips Easter', () => {
    expect(nextTargetBusinessDay('2027-03-25')).toBe('2027-03-30')
    expect(nextTargetBusinessDay('2026-12-24')).toBe('2026-12-28')
  })
  test('addTargetBusinessDays', () => {
    expect(addTargetBusinessDays('2027-01-18', 5)).toBe('2027-01-25')
    expect(addTargetBusinessDays('2027-03-24', 3)).toBe('2027-03-31')
    expect(addTargetBusinessDays('2027-01-16', 0)).toBe('2027-01-18')
    expect(addTargetBusinessDays('2027-01-18', 0)).toBe('2027-01-18')
    expect(() => addTargetBusinessDays('2027-01-18', -1)).toThrow(RangeError)
  })
})
