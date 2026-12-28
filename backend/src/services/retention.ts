// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { db } from '../db/index'
import { membershipApplications } from '../db/schema'
import { and, eq, isNull, lt, or, type SQL } from 'drizzle-orm'
import { logger } from '../common/logger'
import { deleteExpiredChallenges } from '../common/captchaReplay'
import { runMemberRetention } from './memberRetention'
import { runAccountLifecycle } from './accountLifecycle'
import { runAccountDeletion } from './accountDeletion'
import { runSepaMaintenance } from './sepaRuns'
import { deleteAuditLogOlderThan } from './auditLog'
import { getConfig } from '../config'
import { recordRun, registerJob } from './jobStatus'

/**
 * Retention of membership applications (see docs/6-membership-application.md).
 *
 * Personal data that never turned into a membership is deleted on its own:
 * applications whose email address was never confirmed, and rejected ones
 * once the decision can no longer be questioned. Accepted applications are
 * kept as evidence of the mandate and are deleted with their member.
 */

const DAY_MS = 24 * 60 * 60 * 1000

const UNCONFIRMED_MAX_AGE_DAYS = (): number => getConfig().retention.applicationUnconfirmedDays
const REJECTED_MAX_AGE_DAYS = (): number => getConfig().retention.applicationRejectedDays

/** Past the age limit; a confirmation link that still works keeps its application */
export function expiredApplications(status: 'unconfirmed' | 'rejected', maxAgeDays: number, now = new Date()): SQL | undefined {
  const cutoff = new Date(now.getTime() - maxAgeDays * DAY_MS)
  return and(
    eq(membershipApplications.status, status),
    // The clock of a rejection starts with the decision, not the submission
    or(
      lt(membershipApplications.reviewedAt, cutoff),
      and(isNull(membershipApplications.reviewedAt), lt(membershipApplications.createdAt, cutoff))
    ),
    // A resent mail renews the link, not createdAt
    status === 'unconfirmed'
      ? or(isNull(membershipApplications.confirmationExpiresAt), lt(membershipApplications.confirmationExpiresAt, now))
      : undefined
  )
}

async function deleteOlderThan(
  status: 'unconfirmed' | 'rejected',
  maxAgeDays: number
): Promise<number> {
  const deleted = await db
    .delete(membershipApplications)
    .where(expiredApplications(status, maxAgeDays))
    .returning({ id: membershipApplications.id })

  if (deleted.length > 0) {
    logger.info('Membership applications deleted by retention', {
      status,
      maxAgeDays,
      count: deleted.length,
      ids: deleted.map((d) => d.id),
    })
  }

  return deleted.length
}

export async function runRetention(): Promise<{ unconfirmed: number; rejected: number }> {
  const unconfirmed = await deleteOlderThan('unconfirmed', UNCONFIRMED_MAX_AGE_DAYS())
  const rejected = await deleteOlderThan('rejected', REJECTED_MAX_AGE_DAYS())
  // Used captcha challenges only matter until they expire
  await deleteExpiredChallenges()
  // Former members, off unless configured (services/memberRetention.ts)
  await runMemberRetention().catch((err) => logger.error('Member retention failed', { err: String(err) }))
  // Accounts of former members, off unless configured (services/accountLifecycle.ts)
  await runAccountLifecycle().catch((err) => logger.error('Account lifecycle failed', { err: String(err) }))
  // Deleting their LDAP accounts, separate switch (services/accountDeletion.ts). Error name only: no personal data
  await runAccountDeletion().catch((err) => logger.error('Account deletion failed', { err: err instanceof Error ? err.name : 'error' }))
  // SEPA runs: stale mail claims and locks of a crashed process, stored XML after 14 months
  await runSepaMaintenance().catch((err) => logger.error('SEPA maintenance failed', { err: String(err) }))
  await deleteAuditLogOlderThan(getConfig().retention.auditLogMonths).catch((err) => logger.error('Audit log retention failed', { err: String(err) }))
  return { unconfirmed, rejected }
}

/**
 * Runs once at startup and then daily. Deliberately simple: the app runs as
 * a single container, so an interval is enough - no scheduler needed.
 */
export function startRetentionJob(intervalMs = DAY_MS): NodeJS.Timeout {
  registerJob('retention', intervalMs)
  const run = (): void => {
    runRetention()
      .then(() => recordRun('retention', true))
      .catch((err) => {
        recordRun('retention', false)
        logger.error('Retention run failed', { err: String(err) })
      })
  }

  run()
  const timer = setInterval(run, intervalMs)
  timer.unref?.()
  logger.info('Retention job started', {
    intervalHours: intervalMs / (60 * 60 * 1000),
    unconfirmedMaxAgeDays: UNCONFIRMED_MAX_AGE_DAYS(),
    rejectedMaxAgeDays: REJECTED_MAX_AGE_DAYS(),
  })
  return timer
}
