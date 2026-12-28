// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/** Groups of member ids that share one LDAP uid (only groups of two or more) */
export function findDuplicateLdapUids(rows: { id: number; ldapUid: string | null }[]): number[][] {
  const byUid = new Map<string, number[]>()
  for (const row of rows) {
    if (!row.ldapUid) continue
    byUid.set(row.ldapUid, [...(byUid.get(row.ldapUid) ?? []), row.id])
  }
  return [...byUid.values()].filter((ids) => ids.length > 1)
}

/** Count and member ids only: no names, no uids */
export function formatDuplicateReport(groups: number[][]): string {
  return [`Duplicate LDAP uids: ${groups.length}`, ...groups.map((ids) => `  member ids: ${ids.join(', ')}`)].join('\n')
}
