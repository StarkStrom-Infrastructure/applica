// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
// Statutory effective date: terminations received by 30.06 take effect on
// 01.10 of the same year, later ones on 01.10 of the next year
export function computeStatutoryEndDate(now = new Date()): Date {
  const year = now.getMonth() <= 5 ? now.getFullYear() : now.getFullYear() + 1
  return new Date(year, 9, 1)
}

// YYYY-MM-DD in local time - toISOString() would shift the day across the
// UTC boundary
export function toIsoDate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

// Active until the end date has passed, like the backend (end IS NULL OR end > today)
export function hasEnded(endDate: string | null | undefined, now = new Date()): boolean {
  return !!endDate && endDate.slice(0, 10) <= toIsoDate(now)
}

/** Today's calendar day in the browser's time zone, YYYY-MM-DD */
export const todayIso = (now = new Date()): string => toIsoDate(now)
