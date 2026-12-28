// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { asc, isNotNull } from 'drizzle-orm'
import { db } from '../db'
import { members } from '../schema'
import { findDuplicateLdapUids, formatDuplicateReport } from '../duplicateLdapUids'

/**
 * Read-only: which LDAP uids are linked to more than one member record.
 * Prints the count and, per duplicate, the member ids - no names, no uids.
 *
 *   bun run db:duplicate-ldap-uids
 *
 * Fix them by unlinking all but one record in the portal. Once the report is
 * empty, the unique index can be added (docs/7-todo.md).
 */
const rows = await db
  .select({ id: members.id, ldapUid: members.ldapUid })
  .from(members)
  .where(isNotNull(members.ldapUid))
  .orderBy(asc(members.id))

console.log(formatDuplicateReport(findDuplicateLdapUids(rows)))
process.exit(0)
