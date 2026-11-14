import { db } from '../db/index'
import { members } from '../db/schema'
import { logger } from '../common/logger'
import { getConfig } from '../config'
import { recordRun, registerJob } from './jobStatus'
import { fetchSlackUsers, type SlackUser } from './slackClient'

/**
 * Slack comparison for the board: who is in the workspace without an active
 * membership (to deactivate by hand in Slack's admin UI, also keeps the
 * workspace under the 250 free members) and which active members are not in
 * Slack (to invite). Read-only: the member list is fetched daily (and on
 * request) and kept in memory only, so a restart loses nothing but the cache.
 * Matching is by the lower-cased email address against both member addresses.
 * Off unless SLACK_BOT_TOKEN is set.
 */


const RETRY_MS = 10 * 60 * 1000

export const slackEnabled = (): boolean => getConfig().slack !== null

export type Snapshot = { users: SlackUser[]; fetchedAt: Date }
export type MemberRow = {
  firstName: string
  lastName: string
  emailPrivate: string | null
  emailUniversity: string | null
  membershipEndDate: string | Date | null
}
export type SlackAccount = { id: string; name: string; email: string | null; guest: boolean; endDate: string | null }
export type SlackReport = {
  fetchedAt: string | null
  /** Slack sent no email addresses (scope users:read.email missing): the lists would be wrong and stay empty */
  emailsMissing: boolean
  counts: { slackAccounts: number; activeMembers: number; slackWithoutMembership: number; membersWithoutSlack: number; unmatchedGuests: number }
  slackWithoutMembership: SlackAccount[]
  membersWithoutSlack: { name: string; email: string | null }[]
  unmatchedGuests: SlackAccount[]
}

const norm = (v: string | null | undefined): string | null => v?.trim().toLowerCase() || null

/** Today in the club's time zone, as the date columns hold it */
export const todayBerlin = (now = new Date()): string => now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })

/** The date column comes back as 'YYYY-MM-DD'; a Date (other driver mode) is read the same way */
const dayOf = (v: string | Date | null): string | null =>
  v === null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)

/**
 * NULL or today and later is active (the end date itself still counts). The
 * members table only holds accepted members (applications live elsewhere) and
 * has no deleted/archived state, so the end date is the only criterion.
 */
const isActive = (m: MemberRow, today: string): boolean => {
  const end = dayOf(m.membershipEndDate)
  return end === null || end >= today
}

const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name, 'de')

export function buildReport(snapshot: Snapshot, rows: MemberRow[], today: string): SlackReport {
  const active = rows.filter((m) => isActive(m, today))
  const emailsOf = (m: MemberRow): string[] => [norm(m.emailPrivate), norm(m.emailUniversity)].filter((e): e is string => e !== null)

  const activeEmails = new Set(active.flatMap(emailsOf))
  // Latest end date per address, to tell an ex-member from somebody unknown
  const ended = new Map<string, string>()
  for (const m of rows.filter((r) => !isActive(r, today))) {
    const end = dayOf(m.membershipEndDate) as string
    for (const e of emailsOf(m)) if ((ended.get(e) ?? '') < end) ended.set(e, end)
  }

  const live = snapshot.users.filter((u) => !u.deleted)
  // Without the scope users:read.email Slack answers ok but sends no addresses
  const emailsMissing = live.length > 0 && live.filter((u) => u.email).length / live.length < 0.5
  if (emailsMissing) {
    return {
      fetchedAt: snapshot.fetchedAt.toISOString(),
      emailsMissing,
      counts: { slackAccounts: live.length, activeMembers: active.length, slackWithoutMembership: 0, membersWithoutSlack: 0, unmatchedGuests: 0 },
      slackWithoutMembership: [],
      membersWithoutSlack: [],
      unmatchedGuests: [],
    }
  }
  const slackEmails = new Set(live.flatMap((u) => (u.email ? [u.email] : [])))
  const account = (u: SlackUser): SlackAccount => ({
    id: u.id,
    name: u.name,
    email: u.email,
    guest: u.guest,
    endDate: u.email ? (ended.get(u.email) ?? null) : null,
  })
  const unmatched = live.filter((u) => !(u.email && activeEmails.has(u.email)))

  const slackWithoutMembership = unmatched.filter((u) => !u.guest).map(account).sort(byName)
  const unmatchedGuests = unmatched.filter((u) => u.guest).map(account).sort(byName)
  const membersWithoutSlack = active
    .filter((m) => !emailsOf(m).some((e) => slackEmails.has(e)))
    .map((m) => ({ name: `${m.firstName} ${m.lastName}`.trim(), email: norm(m.emailPrivate) ?? norm(m.emailUniversity) }))
    .sort(byName)

  return {
    fetchedAt: snapshot.fetchedAt.toISOString(),
    emailsMissing,
    counts: {
      slackAccounts: live.length,
      activeMembers: active.length,
      slackWithoutMembership: slackWithoutMembership.length,
      membersWithoutSlack: membersWithoutSlack.length,
      unmatchedGuests: unmatchedGuests.length,
    },
    slackWithoutMembership,
    membersWithoutSlack,
    unmatchedGuests,
  }
}

let snapshot: Snapshot | null = null
let inFlight: Promise<Snapshot> | null = null
let lastAttemptAt: Date | null = null
let lastFailed = false

export type SlackStatus = { running: boolean; lastAttemptAt: string | null; lastError: boolean }
export const slackStatus = (): SlackStatus => ({ running: inFlight !== null, lastAttemptAt: lastAttemptAt?.toISOString() ?? null, lastError: lastFailed })

/** Fetches the member list now; concurrent calls share one request to Slack */
export function refreshSlack(retryBudget?: number): Promise<Snapshot> {
  const cfg = getConfig().slack
  if (!cfg) return Promise.reject(new Error('Slack is not configured'))
  inFlight ??= fetchSlackUsers(cfg.token, retryBudget === undefined ? {} : { maxRetries: retryBudget })
    .then((users) => {
      lastFailed = false
      return (snapshot = { users, fetchedAt: new Date() })
    })
    .catch((err: unknown) => {
      lastFailed = true
      throw err
    })
    .finally(() => {
      lastAttemptAt = new Date()
      inFlight = null
    })
  return inFlight
}

export const lastSnapshot = (): Snapshot | null => snapshot

async function loadMembers(): Promise<MemberRow[]> {
  return db
    .select({
      firstName: members.firstName,
      lastName: members.lastName,
      emailPrivate: members.emailPrivate,
      emailUniversity: members.emailUniversity,
      membershipEndDate: members.membershipEndDate,
    })
    .from(members)
    
}

/** The report from the cached snapshot; null while nothing was fetched yet */
export async function getSlackReport(now = new Date()): Promise<SlackReport | null> {
  if (!snapshot) return null
  return buildReport(snapshot, await loadMembers(), todayBerlin(now))
}

/** Test helper */
export function resetSlackSnapshot(): void {
  snapshot = null
  inFlight = null
  lastAttemptAt = null
  lastFailed = false
}

/** Runs once at startup and then every SLACK_SYNC_INTERVAL_MS (default 24 h); null when off */
export function startSlackJob(): NodeJS.Timeout | null {
  const cfg = getConfig().slack
  if (!cfg) return null
  registerJob('slack', cfg.syncIntervalMs)
  const run = (): void => {
    refreshSlack()
      .then(() => recordRun('slack', true))
      .catch((err) => {
        recordRun('slack', false)
        logger.error('Slack sync failed', { err: err instanceof Error ? err.message : 'unexpected error' })
        // Not another 24 h: try again soon
        setTimeout(run, Math.min(RETRY_MS, cfg.syncIntervalMs)).unref?.()
      })
  }
  run()
  const timer = setInterval(run, cfg.syncIntervalMs)
  timer.unref?.()
  logger.info('Slack job started', { intervalHours: cfg.syncIntervalMs / (60 * 60 * 1000) })
  return timer
}
