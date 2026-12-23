import { describe, expect, test } from 'bun:test'
import { todayIso } from '../membershipDates'

describe('todayIso', () => {
  test('is the local calendar day, also just after midnight', () => {
    expect(todayIso(new Date(2026, 5, 1, 0, 30))).toBe('2026-06-01')
    expect(todayIso(new Date(2026, 5, 1, 23, 30))).toBe('2026-06-01')
  })
})
