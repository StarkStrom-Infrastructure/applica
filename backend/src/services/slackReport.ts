// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { db } from '../db/index'
import { members } from '../db/schema'
import { logger } from '../common/logger'
import { getConfig } from '../config'
import { recordRun, registerJob } from './jobStatus'
import { getLdapClient, safeUnbind, ldapConfig } from '../ldap'
import { fetchSlackUsers, type SlackUser } from './slackClient'

/**
 * Slack comparison for the board: who is in the workspace without an active
 * membership (to deactivate by hand in Slack's admin UI, also keeps the
 * workspace under the 250 free members) and which active members are not in
 * Slack (to invite). Read-only: the member list is fetched daily (and on
 * request) and kept in memory only, so a restart loses nothing but the cache.
 * Matching is by the lower-cased email address against the member's private
 * and university address, the mail and mailAlias attributes of the linked LDAP
 * account and the club address first.last@ORG_MAIL_DOMAIN (only while that is
 * unique among all members; not guessed when the domain is unset). Accounts and members that stay unmatched but
 * share a unique name are listed as likely matches for review; they are not
 * counted as matched.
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
  /** mail and mailAlias of the linked LDAP account (empty if none or LDAP unreachable) */
  ldapEmails?: string[]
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
  /** Unmatched accounts and members with the same unique name: for review, not counted as matched */
  likelyMatches: { slack: SlackAccount; member: { name: string; email: string | null } }[]
  /** LDAP could not be read: its addresses were not used, the lists may be too long */
  ldapDegraded: boolean
}

/** Lower case ASCII letters only, umlauts transliterated: "Müller-Lüdenscheidt" -> "muellerluedenscheidt" */
export const plainName = (v: string): string =>
  v
    .normalize('NFD')
    .toLowerCase()
    .replace(/a\u0308/g, 'ae')
    .replace(/o\u0308/g, 'oe')
    .replace(/u\u0308/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/æ/g, 'ae')
    .replace(/œ/g, 'oe')
    .replace(/[øð]/g, 'o')
    .replace(/[łľ]/g, 'l')
    .replace(/đ/g, 'd')
    .replace(/þ/g, 'th')
    .replace(/ı/g, 'i')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z]/g, '')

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

export function buildReport(snapshot: Snapshot, rows: MemberRow[], today: string, ldapDegraded = false, mailDomain?: string): SlackReport {
  const active = rows.filter((m) => isActive(m, today))
  const clubAddress = (m: MemberRow): string | null => {
    const f = plainName(m.firstName)
    const l = plainName(m.lastName)
    return mailDomain && f && l ? `${f}.${l}@${mailDomain}` : null
  }
  // vorname.nachname@club is a guess: only used when exactly one member, active or ended, has it
  // (an ex-member's old club account must not be attributed to a namesake)
  const clubCount = new Map<string, number>()
  for (const m of rows) {
    const a = clubAddress(m)
    if (a) clubCount.set(a, (clubCount.get(a) ?? 0) + 1)
  }
  const emailsOf = (m: MemberRow): string[] => {
    const club = clubAddress(m)
    return [
      ...new Set(
        [norm(m.emailPrivate), norm(m.emailUniversity), ...(m.ldapEmails ?? []).map(norm), club && clubCount.get(club) === 1 ? club : null].filter((e): e is string => e !== null)
      ),
    ]
  }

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
      likelyMatches: [],
      ldapDegraded,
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
  const noSlack = active.filter((m) => !emailsOf(m).some((e) => slackEmails.has(e)))
  const contact = (m: MemberRow) => ({ name: `${m.firstName} ${m.lastName}`.trim(), email: norm(m.emailPrivate) ?? norm(m.emailUniversity) })
  const membersWithoutSlack = noSlack.map(contact).sort(byName)

  // Name hints: same plain name on exactly one unmatched account and exactly one active member
  const memberKeys = (m: MemberRow): string[] => [...new Set([plainName(m.firstName + m.lastName), plainName(m.lastName + m.firstName)])].filter(Boolean)
  const memberByKey = new Map<string, MemberRow[]>()
  for (const m of active) for (const k of memberKeys(m)) memberByKey.set(k, [...(memberByKey.get(k) ?? []), m])
  const slackByKey = new Map<string, SlackUser[]>()
  for (const u of unmatched.filter((x) => !x.guest)) {
    for (const k of new Set([u.realName, u.name].map((n) => plainName(n ?? '')).filter(Boolean))) slackByKey.set(k, [...(slackByKey.get(k) ?? []), u])
  }
  // A member pairs with an account when both are the only ones with that name; ambiguity on either side drops the hint
  const candidates = new Map<MemberRow, SlackUser[]>()
  for (const m of noSlack) {
    const keys = memberKeys(m)
    if (keys.some((k) => memberByKey.get(k)?.length !== 1)) continue
    const users = new Map<string, SlackUser>()
    for (const k of keys) for (const u of slackByKey.get(k) ?? []) users.set(u.id, u)
    candidates.set(m, [...users.values()])
  }
  const claims = new Map<string, number>()
  for (const users of candidates.values()) for (const u of users) claims.set(u.id, (claims.get(u.id) ?? 0) + 1)
  const likely: { slack: SlackAccount; member: { name: string; email: string | null } }[] = []
  for (const [m, users] of candidates) {
    const u = users[0]
    if (users.length === 1 && u && claims.get(u.id) === 1) likely.push({ slack: account(u), member: contact(m) })
  }
  const likelyMatches = likely.sort((a, b) => byName(a.slack, b.slack))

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
    likelyMatches,
    ldapDegraded,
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

/** mail and mailAlias per uid from LDAP; ok=false (and logged) when LDAP is unreachable, the report then falls back to the database addresses and says so */
export async function loadLdapEmails(): Promise<{ byUid: Map<string, string[]>; ok: boolean }> {
  const byUid = new Map<string, string[]>()
  let ok = true
  let client
  try {
    client = await getLdapClient()
    const { searchEntries } = await client.search(`${ldapConfig.peopleOu},${ldapConfig.baseDn}`, {
      scope: 'sub',
      filter: '(uid=*)',
      paged: true,
      attributes: ['uid', 'mail', 'mailAlias'],
    })
    const all = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x) => String(x).trim().toLowerCase()).filter(Boolean)
    for (const e of searchEntries) {
      const uid = all(e['uid'])[0]
      if (uid) byUid.set(uid, [...all(e['mail']), ...all(e['mailAlias'])])
    }
  } catch (err) {
    ok = false
    logger.warn('Slack report: LDAP addresses not available', { err: err instanceof Error ? err.message : 'unexpected error' })
  } finally {
    await safeUnbind(client)
  }
  return { byUid, ok }
}

async function loadMembers(): Promise<{ rows: MemberRow[]; ldapOk: boolean }> {
  const [dbRows, ldap] = await Promise.all([
    db
      .select({
        firstName: members.firstName,
        lastName: members.lastName,
        emailPrivate: members.emailPrivate,
        emailUniversity: members.emailUniversity,
        membershipEndDate: members.membershipEndDate,
        ldapUid: members.ldapUid,
      })
      .from(members),
    loadLdapEmails(),
  ])
  return { rows: dbRows.map(({ ldapUid, ...m }) => ({ ...m, ldapEmails: ldapUid ? (ldap.byUid.get(ldapUid.toLowerCase()) ?? []) : [] })), ldapOk: ldap.ok }
}

/** The report from the cached snapshot; null while nothing was fetched yet */
export async function getSlackReport(now = new Date()): Promise<SlackReport | null> {
  if (!snapshot) return null
  const { rows, ldapOk } = await loadMembers()
  return buildReport(snapshot, rows, todayBerlin(now), !ldapOk, getConfig().org.mailDomain)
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
  if (!getConfig().org.mailDomain) logger.warn('Slack report: ORG_MAIL_DOMAIN is not set, first.last@ addresses are not matched')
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
