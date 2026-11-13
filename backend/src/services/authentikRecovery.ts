import { and, eq, lt, lte, sql } from 'drizzle-orm'
import { db } from '../db/index'
import { authentikRecoveryJobs } from '../db/schema'
import { logger } from '../common/logger'

/**
 * "Set your password" mail for new members, sent by authentik itself.
 *
 * Applica creates the LDAP account; authentik only knows the user after its
 * LDAP source sync, so its recovery flow silently sends nothing for a user
 * that does not exist there yet. Instead, every new member becomes a job:
 * find the user in authentik (nudging the LDAP sync along), then have
 * authentik send the recovery mail. Jobs live in the database, so a restart
 * loses nothing, and are retried with backoff for up to 30 minutes.
 *
 * Disabled unless AUTHENTIK_URL, AUTHENTIK_TOKEN and AUTHENTIK_RECOVERY_STAGE
 * are all set; the welcome mail then carries the recovery flow link as before.
 * API: authentik 2026.8 (/api/v3 schema.yml).
 */

export type AuthentikConfig = {
  baseUrl: string
  token: string
  /** UUID of the email stage the recovery mail is sent with */
  recoveryStage: string
  /** Slug of the LDAP source whose sync is triggered while the user is missing */
  ldapSourceSlug?: string
}

export const MAX_AGE_MS = 30 * 60 * 1000
const REQUEST_TIMEOUT_MS = 10_000
const TICK_MS = 15_000
const KEEP_DAYS = 30

export function authentikConfig(): AuthentikConfig | null {
  const baseUrl = process.env['AUTHENTIK_URL']?.trim().replace(/\/+$/, '')
  const token = process.env['AUTHENTIK_TOKEN']?.trim()
  const recoveryStage = process.env['AUTHENTIK_RECOVERY_STAGE']?.trim()
  if (!baseUrl || !token || !recoveryStage) return null
  return { baseUrl, token, recoveryStage, ldapSourceSlug: process.env['AUTHENTIK_LDAP_SOURCE_SLUG']?.trim() || undefined }
}

export const authentikEnabled = (): boolean => authentikConfig() !== null

/** An authentik call that failed; `retryable` = worth trying again later */
export class AuthentikError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message)
  }
}

type Fetch = typeof fetch

async function call(cfg: AuthentikConfig, fetchFn: Fetch, method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
  let res: Response
  try {
    res = await fetchFn(`${cfg.baseUrl}/api/v3${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {
    // Never carry the original error along: it can quote the URL
    throw new AuthentikError('authentik unreachable', true)
  }

  if (!res.ok) {
    // 401/403 (token, permissions) and 400 are configuration or data
    // problems a retry will not fix; 408/429/5xx will pass
    const retryable = res.status >= 500 || res.status === 408 || res.status === 429
    throw new AuthentikError(`authentik answered HTTP ${res.status} on ${method} ${path.split('?')[0].replace(/\/\d+\//, '/{id}/')}`, retryable)
  }

  if (res.status === 204) return null
  return res.json().catch(() => null)
}

/** The authentik user with this username, or null while it is not synced yet */
export async function findUser(cfg: AuthentikConfig, username: string, fetchFn: Fetch = fetch): Promise<number | null> {
  const data = (await call(cfg, fetchFn, 'GET', `/core/users/?username=${encodeURIComponent(username)}`)) as {
    results?: { pk: number; username: string }[]
  } | null
  const hit = data?.results?.find((u) => u.username.toLowerCase() === username.toLowerCase())
  return hit ? hit.pk : null
}

/**
 * Runs the LDAP source's sync schedule now. The API has no direct "sync"
 * endpoint; the source's schedule (actor ldap_sync) is triggered instead.
 */
export async function triggerLdapSync(cfg: AuthentikConfig, fetchFn: Fetch = fetch): Promise<boolean> {
  if (!cfg.ldapSourceSlug) return false
  const source = (await call(cfg, fetchFn, 'GET', `/sources/ldap/${encodeURIComponent(cfg.ldapSourceSlug)}/`)) as { pk?: string } | null
  if (!source?.pk) return false
  const schedules = (await call(cfg, fetchFn, 'GET', `/tasks/schedules/?rel_obj_id=${encodeURIComponent(source.pk)}`)) as {
    results?: { id: string; actor_name: string }[]
  } | null
  const schedule = schedules?.results?.find((s) => s.actor_name.endsWith('ldap_sync'))
  if (!schedule) return false
  await call(cfg, fetchFn, 'POST', `/tasks/schedules/${encodeURIComponent(schedule.id)}/send/`)
  return true
}

export async function sendRecoveryMail(cfg: AuthentikConfig, userPk: number, fetchFn: Fetch = fetch): Promise<void> {
  await call(cfg, fetchFn, 'POST', `/core/users/${userPk}/recovery_email/`, { email_stage: cfg.recoveryStage })
}

export type AttemptResult =
  | { status: 'sent' }
  | { status: 'retry'; delayMs: number; error: string }
  | { status: 'failed'; error: string }

/** 30 s, 1 min, 2 min, 4 min, then every 5 min */
export const backoffMs = (attempts: number): number => Math.min(30_000 * 2 ** attempts, 300_000)

/**
 * One try for one job. The LDAP sync is nudged on the first miss and then
 * on every third, not on every try: a sync run takes a while itself.
 */
export async function attempt(
  cfg: AuthentikConfig,
  job: { username: string; attempts: number; createdAt: Date },
  now: Date = new Date(),
  fetchFn: Fetch = fetch
): Promise<AttemptResult> {
  const expired = now.getTime() - job.createdAt.getTime() >= MAX_AGE_MS
  try {
    const pk = await findUser(cfg, job.username, fetchFn)
    if (pk === null) {
      if (job.attempts % 3 === 0) {
        await triggerLdapSync(cfg, fetchFn).catch((err) =>
          logger.warn('authentik LDAP sync trigger failed', { err: String(err) })
        )
      }
      return expired
        ? { status: 'failed', error: 'user did not appear in authentik in time' }
        : { status: 'retry', delayMs: backoffMs(job.attempts), error: 'user not in authentik yet' }
    }
    await sendRecoveryMail(cfg, pk, fetchFn)
    return { status: 'sent' }
  } catch (err) {
    const message = err instanceof AuthentikError ? err.message : 'unexpected error'
    if (err instanceof AuthentikError && err.retryable && !expired) {
      return { status: 'retry', delayMs: backoffMs(job.attempts), error: message }
    }
    return { status: 'failed', error: message }
  }
}

/** How long a claimed job stays invisible to other runs; a crash re-sends after this */
const LEASE_MS = 2 * 60 * 1000

/**
 * Queues the mail for a new member; a no-op while authentik is not
 * configured. A second call while a job is still open changes nothing.
 */
export async function enqueueRecoveryMail(username: string): Promise<boolean> {
  if (!authentikEnabled()) return false
  const now = new Date()
  const inserted = await db
    .insert(authentikRecoveryJobs)
    .values({ username, nextAttemptAt: now, createdAt: now, updatedAt: now })
    .onConflictDoNothing({ target: authentikRecoveryJobs.username, where: sql`status = 'pending'` })
    .returning({ id: authentikRecoveryJobs.id })
  logger.info('authentik recovery mail queued', { jobId: inserted[0]?.id ?? null, alreadyQueued: inserted.length === 0 })
  return true
}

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
      // attempt() counts the tries before this one
      const result = await attempt(cfg, { ...job, attempts: job.attempts - 1 }, now)
      const done = { updatedAt: new Date() }
      if (result.status === 'sent') {
        await db.update(authentikRecoveryJobs).set({ ...done, status: 'sent', lastError: null }).where(eq(authentikRecoveryJobs.id, id))
        logger.info('authentik recovery mail sent', { jobId: id, attempts: job.attempts })
      } else if (result.status === 'retry') {
        await db
          .update(authentikRecoveryJobs)
          .set({ ...done, lastError: result.error, nextAttemptAt: new Date(now.getTime() + result.delayMs) })
          .where(eq(authentikRecoveryJobs.id, id))
      } else {
        await db.update(authentikRecoveryJobs).set({ ...done, status: 'failed', lastError: result.error }).where(eq(authentikRecoveryJobs.id, id))
        logger.error('authentik recovery mail failed', { jobId: id, attempts: job.attempts, reason: result.error })
      }
    }

    await db
      .delete(authentikRecoveryJobs)
      .where(and(lt(authentikRecoveryJobs.updatedAt, new Date(now.getTime() - KEEP_DAYS * 86_400_000)), eq(authentikRecoveryJobs.status, 'sent')))
    return handled
  } finally {
    running = false
  }
}

/** Starts the worker; jobs left over from before a restart are picked up at once */
export function startAuthentikRecoveryWorker(): NodeJS.Timeout | null {
  const cfg = authentikConfig()
  if (!cfg) return null
  const tick = (): void => {
    runDueJobs().catch((err) => logger.error('authentik recovery run failed', { err: String(err) }))
  }
  tick()
  const timer = setInterval(tick, TICK_MS)
  timer.unref?.()
  logger.info('authentik recovery mail enabled', { ldapSync: Boolean(cfg.ldapSourceSlug) })
  return timer
}
