// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { and, eq, isNotNull, isNull, lt, notExists, sql } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { db } from '../db/index'
import { dunningCases, instructionAcknowledgements, members, membershipApplications } from '../db/schema'
import { logger } from '../common/logger'
import { withLdap } from '../withLdap'
import { assertLdapTargetAllowed } from './ldapGuard'
import { deleteMember } from './memberService'
import { entryHoldsMailbox } from './ldapMailbox'
import { getConfig } from '../config'

/**
 * Retention of data of former members (docs/6-membership-application.md).
 * Off unless configured:
 *
 *   RETENTION_MEMBER_MINIMISE_MONTHS  months after the end of the membership
 *                                     (suggested 14 = SEPA mandate retention)
 *   RETENTION_MEMBER_DELETE_YEARS     years after the end of the membership
 *                                     (suggested 10), only minimised members
 *   RETENTION_DRY_RUN=true            only log counts, change nothing
 *
 * Members with an open dunning case are never touched. Minimising clears
 * everything but the membership record: id, number, names, membership dates,
 * fee/payment flags, the dunning cases and the publication consent
 * (proof for photos that may stay published) stay. The university address goes
 * as well: dunning cases keep their own recipient address, and an open case
 * (the only one that needs a contact) blocks minimising anyway. The accepted
 * application of the member is stripped the same way (it holds IBAN, address
 * and signature too). Deleting removes the member, its LDAP user and the
 * accepted application(s) (memberService.deleteMember). A member whose account
 * has a mailbox is not deleted: record, account and mailbox stay.
 * Rollback: unset the variables; cleared data cannot be restored.
 */

export type MemberRetentionConfig = { minimiseMonths: number | null; deleteYears: number | null; dryRun: boolean }

export function memberRetentionConfig(): MemberRetentionConfig {
  return getConfig().retention.member
}

export type MemberRetentionResult = {
  minimised: number
  deleted: number
  skipped: number
  /** past the delete age but kept: the linked account has a mailbox */
  mailboxAccounts: number
  orphanApplications: number
  dryRun: boolean
}

const noOpenDunning = (): ReturnType<typeof notExists> =>
  notExists(
    db
      .select({ one: sql`1` })
      .from(dunningCases)
      .where(and(eq(dunningCases.memberId, members.id), eq(dunningCases.status, 'open')))
  )

/** The columns that hold personal data of a member (see the header for what stays) */
const MINIMISED_MEMBER = {
  ibanEncrypted: null,
  bicEncrypted: null,
  accountHolder: null,
  street: null,
  houseNumber: null,
  postalCode: null,
  city: null,
  phoneLandline: null,
  phoneMobile: null,
  birthDate: null,
  emergencyContactName: null,
  emergencyContactPhone: null,
  studentId: null,
  faculty: null,
  degree: null,
  courseId: null,
  courseOther: null,
  semester: null,
  notes: null,
  emailPrivate: null,
  emailUniversity: null,
  applicationSignaturePlace: null,
} as const

async function minimiseMembers(months: number, dryRun: boolean): Promise<number> {
  const due = and(
    isNotNull(members.membershipEndDate),
    isNull(members.minimisedAt),
    sql`${members.membershipEndDate} < current_date - make_interval(months => ${months})`,
    noOpenDunning()
  )

  if (dryRun) {
    const [row] = await db.select({ count: sql<number>`count(*)` }).from(members).where(due)
    return Number(row?.count ?? 0)
  }

  return db.transaction(async (tx) => {
    const done = await tx
      .update(members)
      .set({ ...MINIMISED_MEMBER, minimisedAt: new Date(), updatedAt: new Date() })
      .where(due)
      .returning({ id: members.id })
    const ids = done.map((m) => m.id)

    // The accepted application of those members holds the same data
    for (const id of ids) {
      await tx
        .update(membershipApplications)
        .set({
          birthDate: null,
          faculty: null,
          studentId: null,
          street: null,
          houseNumber: null,
          postalCode: null,
          city: null,
          phoneLandline: null,
          phoneMobile: null,
          emailUniversity: null,
          emailPrivate: '',
          degree: null,
          courseOther: null,
          emergencyContactName: null,
          emergencyContactPhone: null,
          accountHolder: null,
          ibanEncrypted: null,
          bicEncrypted: null,
          signaturePng: null,
          signedPlace: null,
          submittedIp: null,
          updatedAt: new Date(),
        })
        .where(eq(membershipApplications.memberId, id))
      // Instruction signatures too; the confirmed fact (who, when, version) stays
      await tx
        .update(instructionAcknowledgements)
        .set({ signaturePng: null, signedPlace: null, note: null })
        .where(eq(instructionAcknowledgements.memberId, id))
    }
    return ids.length
  })
}

/** Minimised members past the delete age; leader and board accounts are never deleted from here */
async function deleteMembers(years: number, dryRun: boolean): Promise<{ deleted: number; skipped: number; mailboxAccounts: number }> {
  const due = and(
    isNotNull(members.minimisedAt),
    isNotNull(members.membershipEndDate),
    sql`${members.membershipEndDate} < current_date - make_interval(years => ${years})`,
    noOpenDunning()
  )
  const rows = await db.select({ id: members.id, ldapUid: members.ldapUid }).from(members).where(due)
  let deleted = 0
  let skipped = 0
  let mailboxAccounts = 0
  for (const row of rows) {
    try {
      if (row.ldapUid) {
        const mailbox = await withLdap(async (client) => {
          try {
            // operator 'system' is not board: refuses leader/board accounts and everything outside the people tree
            const user = await assertLdapTargetAllowed(client, row.ldapUid as string, 'system')
            return await entryHoldsMailbox(client, user.dn, getConfig().org.mailDomain)
          } catch (err) {
            // A vanished LDAP user is fine (deleteMember copes), a protected one is not
            if (!(err instanceof HTTPException) || err.status !== 404) throw err
            return false
          }
        })
        if (mailbox) {
          mailboxAccounts++
          continue
        }
      }
      if (!dryRun) await deleteMember(row.id)
      deleted++
    } catch {
      skipped++
    }
  }
  return { deleted, skipped, mailboxAccounts }
}

/**
 * Accepted applications whose member is gone (member_id was SET NULL by the
 * old FK behaviour) still hold signature and IBAN. A day of grace: accepting
 * sets the status before the member exists.
 */
async function deleteOrphanApplications(dryRun: boolean): Promise<number> {
  const orphan = and(
    eq(membershipApplications.status, 'accepted'),
    isNull(membershipApplications.memberId),
    lt(membershipApplications.updatedAt, sql`now() - interval '1 day'`)
  )
  if (dryRun) {
    const [row] = await db.select({ count: sql<number>`count(*)` }).from(membershipApplications).where(orphan)
    return Number(row?.count ?? 0)
  }
  const gone = await db.delete(membershipApplications).where(orphan).returning({ id: membershipApplications.id })
  return gone.length
}

export async function runMemberRetention(config = memberRetentionConfig()): Promise<MemberRetentionResult | null> {
  const { minimiseMonths, deleteYears, dryRun } = config
  if (minimiseMonths === null && deleteYears === null) return null

  const result: MemberRetentionResult = { minimised: 0, deleted: 0, skipped: 0, mailboxAccounts: 0, orphanApplications: 0, dryRun }
  if (minimiseMonths !== null) result.minimised = await minimiseMembers(minimiseMonths, dryRun)
  if (deleteYears !== null) {
    Object.assign(result, await deleteMembers(deleteYears, dryRun))
  }
  result.orphanApplications = await deleteOrphanApplications(dryRun)

  // Counts only, never ids or names
  logger.info(dryRun ? 'Member retention (dry run, nothing changed)' : 'Member retention', { ...result })
  return result
}

