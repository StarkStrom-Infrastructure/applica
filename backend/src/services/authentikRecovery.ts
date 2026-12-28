// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { and, eq, lt, lte, sql } from 'drizzle-orm'
import { db } from '../db/index'
import { authentikRecoveryJobs, members } from '../db/schema'
import { logger } from '../common/logger'
import { sendEmail } from './emailService'
import { getConfig } from '../config'
import { recordRun, registerJob } from './jobStatus'

/**
 * Welcome mail of new members, held back until authentik knows the user.
 *
 * Applica creates the LDAP account; authentik only knows the user after its
 * LDAP source sync, and its recovery flow (the link in the welcome mail)
 * silently sends nothing for a user that does not exist there yet. So the
 * welcome mail waits: every new member becomes a job that polls authentik
 * (read-only, `GET /api/v3/core/users/?username=`, needs only view_user)
 * and sends the mail once the user exists. Jobs live in the database, so a
 * restart loses nothing.
 *
 * The mail is never lost: if the user has not appeared after 30 minutes, or
 * authentik fails for good, the mail goes out anyway (the link works later)
 * and a fixed error message is logged. Disabled unless AUTHENTIK_URL and
 * AUTHENTIK_TOKEN are set; the welcome mail is then sent at once.
 */

export type AuthentikConfig = {
  baseUrl: string
  token: string
}

/** After this long without the user in authentik, the mail goes out anyway */
export const MAX_AGE_MS = 30 * 60 * 1000
/** A mail that cannot be sent at all (SMTP down) is given up on after this */
const GIVE_UP_MS = 24 * 60 * 60 * 1000
const REQUEST_TIMEOUT_MS = 10_000
const TICK_MS = 15_000
const KEEP_DAYS = 30

export function authentikConfig(): AuthentikConfig | null {
  return getConfig().authentik.connection
}

export const authentikEnabled = (): boolean => authentikConfig() !== null

/** An authentik call that failed; `retryable` = worth trying again later */
export class AuthentikError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message)
  }
}

type Fetch = typeof fetch

/** Whether authentik knows a user with this username (exact match) */
export async function userExists(cfg: AuthentikConfig, username: string, fetchFn: Fetch = fetch): Promise<boolean> {
  let res: Response
  try {
    res = await fetchFn(`${cfg.baseUrl}/api/v3/core/users/?username=${encodeURIComponent(username)}`, {
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {
    // Never carry the original error along: it can quote the URL
    throw new AuthentikError('authentik unreachable', true)
  }

  if (!res.ok) {
    // 400/401/403 (token, permissions) are configuration problems a retry
    // will not fix; 408/429/5xx will pass
    throw new AuthentikError(`authentik answered HTTP ${res.status}`, res.status >= 500 || res.status === 408 || res.status === 429)
  }

  const data = (await res.json().catch(() => null)) as { results?: { username: string }[] } | null
  return Boolean(data?.results?.some((u) => u.username.toLowerCase() === username.toLowerCase()))
}

const SMTP_RETRY = 'welcome mail not sent, retrying'

export type AttemptResult =
  | { status: 'ready' }
  | { status: 'retry'; delayMs: number; error: string }
  /** Send the mail anyway: the user did not appear in time or authentik fails for good */
  | { status: 'fallback'; error: string }

/** 30 s, 1 min, 2 min, 4 min, then every 5 min */
export const backoffMs = (attempts: number): number => Math.min(30_000 * 2 ** attempts, 300_000)

/** One look at authentik for one job */
export async function attempt(
  cfg: AuthentikConfig,
  job: { username: string; attempts: number; createdAt: Date },
  now: Date = new Date(),
  fetchFn: Fetch = fetch
): Promise<AttemptResult> {
  const expired = now.getTime() - job.createdAt.getTime() >= MAX_AGE_MS
  try {
    if (await userExists(cfg, job.username, fetchFn)) return { status: 'ready' }
    return expired
      ? { status: 'fallback', error: 'user did not appear in authentik in time' }
      : { status: 'retry', delayMs: backoffMs(job.attempts), error: 'user not in authentik yet' }
  } catch (err) {
    const message = err instanceof AuthentikError ? err.message : 'unexpected error'
    if (err instanceof AuthentikError && err.retryable && !expired) {
      return { status: 'retry', delayMs: backoffMs(job.attempts), error: message }
    }
    return { status: 'fallback', error: message }
  }
}

/**
 * Queues the welcome mail for a new member; false while authentik is not
 * configured (the caller then sends it at once). A second call while a job
 * is still open changes nothing.
 */
export async function enqueueWelcomeMail(memberId: number): Promise<boolean> {
  if (!authentikEnabled()) return false
  const now = new Date()
  const inserted = await db
    .insert(authentikRecoveryJobs)
    .values({ memberId, nextAttemptAt: now, createdAt: now, updatedAt: now })
    .onConflictDoNothing({ target: authentikRecoveryJobs.memberId, where: sql`status = 'pending'` })
    .returning({ id: authentikRecoveryJobs.id })
  logger.info('welcome mail queued until authentik knows the user', { jobId: inserted[0]?.id ?? null, alreadyQueued: inserted.length === 0 })
  return true
}

/** How long a claimed job stays invisible to other runs; a crash re-sends after this */
const LEASE_MS = 2 * 60 * 1000

/**
 * Takes a due job for this run: one UPDATE that pushes the next attempt
 * out by the lease and counts the attempt, so two runs (or instances)
 * never work on the same job and a crash mid-way retries after the lease.
 */
async function claim(id: number, now: Date): Promise<typeof authentikRecoveryJobs.$inferSelect | null> {
  const [job] = await db
    .update(authentikRecoveryJobs)
    .set({ attempts: sql`${authentikRecoveryJobs.attempts} + 1`, nextAttemptAt: new Date(now.getTime() + LEASE_MS), updatedAt: now })
    .where(and(eq(authentikRecoveryJobs.id, id), eq(authentikRecoveryJobs.status, 'pending'), lte(authentikRecoveryJobs.nextAttemptAt, now)))
    .returning()
  return job ?? null
}

/** The member's LDAP uid for the lookup, and what the welcome mail needs */
async function loadMember(memberId: number): Promise<{ uid: string; email: string | null } | null> {
  const [m] = await db
    .select({ uid: members.ldapUid, emailPrivate: members.emailPrivate, emailUniversity: members.emailUniversity })
    .from(members)
    .where(eq(members.id, memberId))
    .limit(1)
  if (!m?.uid) return null
  return { uid: m.uid, email: m.emailPrivate || m.emailUniversity || null }
}

let running = false

/** Processes the jobs that are due; returns how many were handled */
export async function runDueJobs(now: Date = new Date()): Promise<number> {
  const cfg = authentikConfig()
  if (!cfg || running) return 0
  running = true
  try {
    const due = await db
      .select({ id: authentikRecoveryJobs.id })
      .from(authentikRecoveryJobs)
      .where(and(eq(authentikRecoveryJobs.status, 'pending'), lte(authentikRecoveryJobs.nextAttemptAt, now)))
      .limit(20)

    let handled = 0
    for (const { id } of due) {
      const job = await claim(id, now)
      if (!job) continue
      handled++
      await handleJob(cfg, job, now)
    }

    await db
      .delete(authentikRecoveryJobs)
      .where(and(lt(authentikRecoveryJobs.updatedAt, new Date(now.getTime() - KEEP_DAYS * 86_400_000)), eq(authentikRecoveryJobs.status, 'sent')))
    return handled
  } finally {
    running = false
  }
}

async function handleJob(cfg: AuthentikConfig, job: typeof authentikRecoveryJobs.$inferSelect, now: Date): Promise<void> {
  const settle = (values: Partial<typeof authentikRecoveryJobs.$inferInsert>): Promise<unknown> =>
    db.update(authentikRecoveryJobs).set({ ...values, updatedAt: new Date() }).where(eq(authentikRecoveryJobs.id, job.id))
  const member = await loadMember(job.memberId)
  if (!member?.email) {
    await settle({ status: 'failed', lastError: 'member has no LDAP uid or email address' })
    logger.error('welcome mail failed', { jobId: job.id, reason: 'member has no LDAP uid or email address' })
    return
  }

  // After an SMTP failure the authentik check is done; attempt() counts the tries before this one
  const result: AttemptResult =
    job.lastError === SMTP_RETRY
      ? { status: 'ready' }
      : await attempt(cfg, { username: member.uid, attempts: job.attempts - 1, createdAt: job.createdAt }, now)
  if (result.status === 'retry') {
    await settle({ lastError: result.error, nextAttemptAt: new Date(now.getTime() + result.delayMs) })
    return
  }

  if (result.status === 'fallback') {
    logger.error('authentik user check failed, sending the welcome mail anyway', { jobId: job.id, attempts: job.attempts, reason: result.error })
  }

  try {
    await sendEmail(member.email, member.uid)
  } catch {
    // The mail server is down: try again, the mail must not get lost
    if (now.getTime() - job.createdAt.getTime() >= GIVE_UP_MS) {
      await settle({ status: 'failed', lastError: 'welcome mail could not be sent' })
      logger.error('welcome mail failed', { jobId: job.id, reason: 'mail server did not accept it for 24 hours' })
    } else {
      await settle({ lastError: SMTP_RETRY, nextAttemptAt: new Date(now.getTime() + backoffMs(job.attempts)) })
    }
    return
  }
  // Outside the try: a failed DB update after a sent mail must not count as an SMTP error and send the mail again
  await settle({ status: 'sent', lastError: result.status === 'fallback' ? result.error : null })
  logger.info('welcome mail sent', { jobId: job.id, attempts: job.attempts, afterFallback: result.status === 'fallback' })
}

/** Starts the worker; jobs left over from before a restart are picked up at once */
export function startAuthentikRecoveryWorker(): NodeJS.Timeout | null {
  const cfg = authentikConfig()
  if (!cfg) return null
  registerJob('authentik', TICK_MS)
  const tick = (): void => {
    runDueJobs()
      .then(() => recordRun('authentik', true))
      .catch((err) => {
        recordRun('authentik', false)
        logger.error('welcome mail queue run failed', { err: String(err) })
      })
  }
  tick()
  const timer = setInterval(tick, TICK_MS)
  timer.unref?.()
  logger.info('welcome mail waits for authentik')
  return timer
}
