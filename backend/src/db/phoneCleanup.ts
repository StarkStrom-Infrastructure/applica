// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { normalisePhone, type PhonePattern } from '../common/phone'

/**
 * One-off cleanup of stored phone numbers (`bun run db:normalise-phones`).
 *
 * Old CSV imports only rewrote a leading 0 to +49, so numbers like
 * `151 2345678` or `0151/2345678` stayed in a form the member validator
 * refuses - and such a record blocks every edit of that member.
 *
 * This file holds the logic without the database and LDAP wiring, so it can
 * be tested with stand-ins; `scripts/normalisePhones.ts` plugs in the real
 * ones. Nothing here prints a phone number or a name: the report is counts.
 */

export const PHONE_FIELDS = ['phoneMobile', 'phoneLandline', 'emergencyContactPhone'] as const
export type PhoneField = (typeof PHONE_FIELDS)[number]
export type PhoneValues = Partial<Record<PhoneField, string>>

export type PhoneRow = {
  id: number
  membershipNumber: string | null
  ldapUid: string | null
} & Record<PhoneField, string | null>

export type PhoneChange = {
  id: number
  membershipNumber: string | null
  ldapUid: string | null
  values: PhoneValues
  /**
   * What a member update mirrors into LDAP `mobile` (mobile, else landline),
   * before and after the cleanup
   */
  mirroredBefore: string
  mirroredAfter: string
}

export type PhoneCleanupPlan = {
  membersChecked: number
  changes: PhoneChange[]
  /** per field: how many values fell into which pattern */
  counts: Record<PhoneField, Partial<Record<PhonePattern, number>>>
  /** members with at least one number the validator still refuses afterwards */
  membersStillInvalid: number
  /** changed members linked to LDAP whose mirrored number changes */
  ldapCandidates: number
}

/** Same rule as memberService.updateMember */
const mirrored = (values: { phoneMobile: string | null; phoneLandline: string | null }): string =>
  values.phoneMobile || values.phoneLandline || ''

export function planPhoneCleanup(rows: PhoneRow[]): PhoneCleanupPlan {
  const counts = Object.fromEntries(PHONE_FIELDS.map((field) => [field, {}])) as PhoneCleanupPlan['counts']
  const changes: PhoneChange[] = []
  let membersStillInvalid = 0

  for (const row of rows) {
    const values: PhoneValues = {}
    let stillInvalid = false

    for (const field of PHONE_FIELDS) {
      const stored = row[field]
      const result = stored === null ? null : normalisePhone(stored)
      const pattern = result?.pattern ?? 'empty'
      counts[field][pattern] = (counts[field][pattern] ?? 0) + 1
      if (result?.changed) {
        values[field] = result.value
      }
      if (pattern === 'unconvertible') {
        stillInvalid = true
      }
    }

    if (stillInvalid) membersStillInvalid++
    if (Object.keys(values).length > 0) {
      changes.push({
        id: row.id,
        membershipNumber: row.membershipNumber,
        ldapUid: row.ldapUid,
        values,
        mirroredBefore: mirrored(row),
        mirroredAfter: mirrored({ ...row, ...values }),
      })
    }
  }

  return {
    membersChecked: rows.length,
    changes,
    counts,
    membersStillInvalid,
    ldapCandidates: changes.filter((c) => c.ldapUid && c.mirroredBefore !== c.mirroredAfter).length,
  }
}

/** The database, as the cleanup needs it */
export type PhoneCleanupStore = {
  /** All members, read only */
  read(): Promise<PhoneRow[]>
  /**
   * All members, locked for the transaction; `update` writes within it. A
   * throw rolls everything back.
   */
  transaction<T>(fn: (rows: PhoneRow[], update: (id: number, values: PhoneValues) => Promise<void>) => Promise<T>): Promise<T>
}

/** The LDAP directory, as the cleanup needs it */
export type LdapMobileDirectory = {
  /** `undefined` when there is no such user */
  getMobile(uid: string): Promise<{ mobile: string | null } | undefined>
  setMobile(uid: string, mobile: string): Promise<void>
  close(): Promise<void>
}

export type PhoneCleanupAudit = {
  memberUpdated(memberId: number, membershipNumber: string, fields: string[]): void
  ldapUserUpdated(uid: string, attributes: string[]): void
}

export type LdapSyncResult = {
  updated: number
  alreadyCurrent: number
  /** LDAP holds another number, or none - left alone */
  leftAlone: number
  userMissing: number
  failed: number
}

export type PhoneCleanupResult = {
  plan: PhoneCleanupPlan
  applied: boolean
  /** null when nothing was synced (dry run, --skip-ldap or no candidates) */
  ldap: LdapSyncResult | null
}

export type PhoneCleanupOptions = {
  apply: boolean
  store: PhoneCleanupStore
  audit: PhoneCleanupAudit
  /** opened only when the run has LDAP work; omitted to skip LDAP */
  openLdap?: () => Promise<LdapMobileDirectory>
  /** for failures that should not stop the run; never gets a number or a name */
  warn?: (message: string, meta: Record<string, unknown>) => void
}

export async function runPhoneCleanup(options: PhoneCleanupOptions): Promise<PhoneCleanupResult> {
  const { apply, store, audit, openLdap, warn = (): void => {} } = options

  if (!apply) {
    return { plan: planPhoneCleanup(await store.read()), applied: false, ldap: null }
  }

  const plan = await store.transaction(async (rows, update) => {
    const planned = planPhoneCleanup(rows)
    for (const change of planned.changes) {
      await update(change.id, change.values)
    }
    return planned
  })

  // Only after the commit: a log line can't be rolled back
  for (const change of plan.changes) {
    audit.memberUpdated(change.id, change.membershipNumber ?? '', Object.keys(change.values))
  }

  const ldapChanges = plan.changes.filter((c) => c.ldapUid && c.mirroredBefore !== c.mirroredAfter)
  if (!openLdap || ldapChanges.length === 0) {
    return { plan, applied: true, ldap: null }
  }

  const ldap: LdapSyncResult = { updated: 0, alreadyCurrent: 0, leftAlone: 0, userMissing: 0, failed: 0 }
  let directory: LdapMobileDirectory
  try {
    directory = await openLdap()
  } catch (err) {
    warn('LDAP unavailable, mobile numbers not synced', { err: String(err) })
    return { plan, applied: true, ldap: { ...ldap, failed: ldapChanges.length } }
  }

  try {
    for (const change of ldapChanges) {
      const uid = change.ldapUid as string
      try {
        const user = await directory.getMobile(uid)
        if (!user) {
          ldap.userMissing++
          continue
        }
        const current = user.mobile?.trim() || ''
        if (current === change.mirroredAfter) {
          ldap.alreadyCurrent++
          continue
        }
        // Only where LDAP holds the same number in the old spelling - a
        // number someone set in LDAP directly is not ours to overwrite
        const sameNumber =
          current !== '' && (current === change.mirroredBefore.trim() || normalisePhone(current).value === change.mirroredAfter)
        if (!sameNumber) {
          ldap.leftAlone++
          continue
        }
        await directory.setMobile(uid, change.mirroredAfter)
        audit.ldapUserUpdated(uid, ['mobile'])
        ldap.updated++
      } catch (err) {
        ldap.failed++
        warn('LDAP mobile sync failed for a member', { memberId: change.id, err: String(err) })
      }
    }
  } finally {
    await directory.close()
  }

  return { plan, applied: true, ldap }
}

const PATTERN_LABELS: Record<PhonePattern, string> = {
  'separators': 'country code, separators removed',
  'trunk-zero': '(0) or 0 after the country code removed',
  'import-mangled': 'old import (+49 before 0049) fixed',
  'international-00': '00 replaced by +',
  'national-0': 'leading 0 replaced by +49',
  'mobile-without-0': 'mobile number without 0, +49 added',
  'country-code-without-plus': '49 without +, + added',
  'valid': 'already valid',
  'empty': 'empty',
  'unconvertible': 'cannot be converted safely - stays invalid',
}
const CONVERTED: PhonePattern[] = [
  'separators',
  'trunk-zero',
  'import-mangled',
  'international-00',
  'national-0',
  'mobile-without-0',
  'country-code-without-plus',
]
const UNCHANGED: PhonePattern[] = ['valid', 'empty', 'unconvertible']

/** The report: counts only, never a number or a name */
export function formatPhoneCleanupReport(result: PhoneCleanupResult): string {
  const { plan } = result
  const width = Math.max(...Object.values(PATTERN_LABELS).map((l) => l.length)) + 2
  const row = (label: string, cells: (string | number)[]): string =>
    label.padEnd(width) + cells.map((c) => String(c).padStart(24)).join('')
  const section = (title: string, patterns: PhonePattern[]): string[] => [
    title,
    ...patterns.map((p) => row(`  ${PATTERN_LABELS[p]}`, PHONE_FIELDS.map((f) => plan.counts[f][p] ?? 0))),
  ]

  const count = (label: string, value: number): string => `${label}:`.padEnd(42) + value
  const lines = [
    result.applied
      ? 'Phone number normalisation - APPLIED'
      : 'Phone number normalisation - DRY RUN, nothing written (run with --apply to write)',
    '',
    count('Members checked', plan.membersChecked),
    count(result.applied ? 'Members changed' : 'Members that would change', plan.changes.length),
    count('Members with a number still invalid', plan.membersStillInvalid),
    count('Linked to LDAP, mirrored number changes', plan.ldapCandidates),
    '',
    row('Values per field', [...PHONE_FIELDS]),
    ...section('converted', CONVERTED),
    ...section('unchanged', UNCHANGED),
  ]

  if (result.ldap) {
    const l = result.ldap
    lines.push(
      '',
      'LDAP attribute mobile',
      count('  updated', l.updated),
      count('  already current', l.alreadyCurrent),
      count('  left alone (other number or none)', l.leftAlone),
      count('  LDAP user not found', l.userMissing),
      count('  failed (see log)', l.failed),
    )
  } else if (!result.applied && plan.ldapCandidates > 0) {
    lines.push('', `--apply also updates LDAP mobile for these ${plan.ldapCandidates} where LDAP holds the same number.`)
  }

  return lines.join('\n')
}
