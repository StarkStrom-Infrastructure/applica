// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Client } from 'ldapts'
import { and, eq, isNull } from 'drizzle-orm'
import { db } from '../db/index'
import { members } from '../db/schema'
import { escapeLdapFilter } from '../common/util'
import { ldapConfig } from '../ldap'
import { withLdap } from '../withLdap'
import { emailsOf, ldapDay } from './accountDeletion'

/**
 * Members linked before the entryUUID column existed have none, so the account deletion keeps them (`unclear`).
 * Active members are stamped at their next login, former ones never log in again. This stamps a link only if the
 * entry is positively the member's: same mail address or same name, and not created after the membership ended.
 */

export type LinkedMember = {
  id: number
  ldapUid: string
  entryUuid: string | null
  endDate: string | null
  firstName: string
  lastName: string
  emails: string[]
}
export type DirectoryEntry = Record<string, unknown>

const OUTCOMES = ['byMail', 'byName', 'entryMissing', 'ambiguous', 'incomplete', 'createdAfterExit', 'uuidTaken', 'otherPerson'] as const
export type Outcome = (typeof OUTCOMES)[number]
export type BackfillResult = Record<Outcome, number> & { withoutUuid: number; stamped: number }

const valuesOf = (raw: unknown): string[] =>
  (Array.isArray(raw) ? raw : [raw]).filter((v): v is string => typeof v === 'string' && v !== '')

const plain = (name: string): string =>
  name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFKD').replace(/[^a-z0-9]/g, '')

/** Which entry belongs to the member, and why (not). `taken` holds the entryUUIDs of all members */
export function judgeLink(member: LinkedMember, entries: DirectoryEntry[], taken: Set<string>): { outcome: Outcome; uuid?: string } {
  const entry = entries[0]
  if (!entry) return { outcome: 'entryMissing' }
  if (entries.length > 1) return { outcome: 'ambiguous' }
  const uuid = valuesOf(entry['entryUUID'])[0]
  const created = ldapDay(entry['createTimestamp'])
  if (!uuid || !created) return { outcome: 'incomplete' }
  if (member.endDate && created > member.endDate) return { outcome: 'createdAfterExit' }
  if (taken.has(uuid)) return { outcome: 'uuidTaken' }

  const mails = [...valuesOf(entry['mail']), ...valuesOf(entry['mailAlias'])].map((m) => m.trim().toLowerCase())
  if (member.emails.some((e) => mails.includes(e))) return { outcome: 'byMail', uuid }

  const first = plain(member.firstName)
  const last = plain(member.lastName)
  const sameName = valuesOf(entry['givenName']).some((n) => plain(n) === first) && valuesOf(entry['sn']).some((n) => plain(n) === last)
  if (first && last && sameName) return { outcome: 'byName', uuid }
  return { outcome: 'otherPerson' }
}

async function entriesOf(client: Client, uid: string): Promise<DirectoryEntry[]> {
  const { searchEntries } = await client.search(`${ldapConfig.peopleOu},${ldapConfig.baseDn}`, {
    scope: 'sub',
    filter: `(uid=${escapeLdapFilter(uid)})`,
    attributes: ['entryUUID', 'createTimestamp', 'mail', 'mailAlias', 'givenName', 'sn'],
    sizeLimit: 2,
  })
  return searchEntries
}

/** Counts per outcome, no names; `write` false changes nothing */
export async function backfillEntryUuids(write: boolean): Promise<BackfillResult> {
  const rows = await db
    .select({
      id: members.id,
      ldapUid: members.ldapUid,
      entryUuid: members.ldapEntryUuid,
      endDate: members.membershipEndDate,
      firstName: members.firstName,
      lastName: members.lastName,
      emailUniversity: members.emailUniversity,
      emailPrivate: members.emailPrivate,
    })
    .from(members)
  const taken = new Set(rows.flatMap((r) => (r.entryUuid ? [r.entryUuid] : [])))
  const open = rows.flatMap((r) =>
    r.ldapUid && !r.entryUuid ? [{ ...r, ldapUid: r.ldapUid, emails: emailsOf(r.emailUniversity, r.emailPrivate) }] : [])

  const result = { withoutUuid: open.length, stamped: 0, ...Object.fromEntries(OUTCOMES.map((o) => [o, 0])) } as BackfillResult
  await withLdap(async (client) => {
    for (const member of open) {
      const { outcome, uuid } = judgeLink(member, await entriesOf(client, member.ldapUid), taken)
      result[outcome]++
      if (!uuid) continue
      taken.add(uuid)
      if (!write) continue
      // Only if nobody relinked or stamped the member in the meantime
      const done = await db
        .update(members)
        .set({ ldapEntryUuid: uuid })
        .where(and(eq(members.id, member.id), eq(members.ldapUid, member.ldapUid), isNull(members.ldapEntryUuid)))
        .returning({ id: members.id })
      result.stamped += done.length
    }
  })
  return result
}
