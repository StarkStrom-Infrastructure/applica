// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/** The latest semesters, newest first, as "WS 2025/26" / "SS 2026"; the same choice for every dunning form */
export function recentSemesters(now = new Date()): string[] {
  const month = now.getMonth() + 1
  let year = now.getFullYear()
  let summer = month >= 4 && month <= 9
  if (month < 4) year -= 1
  const result: string[] = []
  for (let i = 0; i < 8; i++) {
    result.push(summer ? `SS ${year}` : `WS ${year}/${String((year + 1) % 100).padStart(2, '0')}`)
    if (summer) year -= 1
    summer = !summer
  }
  return result
}
