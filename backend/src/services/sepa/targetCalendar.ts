// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * TARGET2 settlement calendar: closed on Saturdays, Sundays, 1 January,
 * Good Friday, Easter Monday, 1 May, 25 and 26 December. Dates are plain
 * calendar dates (YYYY-MM-DD), handled in UTC so the server time zone
 * never shifts them.
 */

const DAY_MS = 86_400_000

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** Parse YYYY-MM-DD strictly (rejects 2027-02-30); null if invalid */
export const parseIsoDate = (value: string): Date | null => {
  const m = DATE_RE.exec(value)
  if (!m) return null
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return toIsoDate(date) === value ? date : null
}

export const toIsoDate = (date: Date): string => date.toISOString().slice(0, 10)

/** Easter Sunday (anonymous Gregorian algorithm / computus) */
export const easterSunday = (year: number): Date => {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return new Date(Date.UTC(year, month - 1, day))
}

const asDate = (date: string | Date): Date => {
  if (date instanceof Date) return date
  const parsed = parseIsoDate(date)
  if (!parsed) throw new RangeError('Invalid date, expected YYYY-MM-DD')
  return parsed
}

/** Accepts a Date (UTC calendar day) or YYYY-MM-DD */
export const isTargetBusinessDay = (input: string | Date): boolean => {
  const date = asDate(input)
  const weekday = date.getUTCDay()
  if (weekday === 0 || weekday === 6) return false
  const month = date.getUTCMonth() + 1
  const day = date.getUTCDate()
  if (month === 1 && day === 1) return false
  if (month === 5 && day === 1) return false
  if (month === 12 && (day === 25 || day === 26)) return false
  const easter = easterSunday(date.getUTCFullYear()).getTime()
  const diffDays = Math.round((date.getTime() - easter) / DAY_MS)
  return diffDays !== -2 && diffDays !== 1
}

/** First TARGET business day strictly after `input` */
export const nextTargetBusinessDay = (input: string | Date): string => addTargetBusinessDays(input, 1)

/** Move `count` (>= 0) business days forward; 0 returns the date itself if it is one, else the next */
export const addTargetBusinessDays = (input: string | Date, count: number): string => {
  if (!Number.isInteger(count) || count < 0) throw new RangeError('count must be a non-negative integer')
  let current = asDate(input).getTime()
  let remaining = count
  if (remaining === 0) {
    while (!isTargetBusinessDay(new Date(current))) current += DAY_MS
    return toIsoDate(new Date(current))
  }
  while (remaining > 0) {
    current += DAY_MS
    if (isTargetBusinessDay(new Date(current))) remaining--
  }
  return toIsoDate(new Date(current))
}

/** Calendar days forward (YYYY-MM-DD in and out) */
export const addDays = (input: string, days: number): string => toIsoDate(new Date(asDate(input).getTime() + days * DAY_MS))
