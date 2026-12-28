// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { findDuplicateLdapUids, formatDuplicateReport } from '../duplicateLdapUids'

describe('duplicate LDAP uids', () => {
  const rows = [
    { id: 1, ldapUid: 'a' },
    { id: 2, ldapUid: 'b' },
    { id: 3, ldapUid: 'a' },
    { id: 4, ldapUid: null },
    { id: 5, ldapUid: null },
  ]

  test('groups only uids used more than once, ignores unlinked', () => {
    expect(findDuplicateLdapUids(rows)).toEqual([[1, 3]])
  })

  test('the report has the count and ids, no uid', () => {
    const report = formatDuplicateReport(findDuplicateLdapUids(rows))
    expect(report).toContain('Duplicate LDAP uids: 1')
    expect(report).toContain('1, 3')
    expect(report).not.toContain('a\n')
  })
})
