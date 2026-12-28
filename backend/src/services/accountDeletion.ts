// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { HTTPException } from 'hono/http-exception'
import { NoSuchObjectError, type Client } from 'ldapts'
import { and, eq, gt, inArray, sql } from 'drizzle-orm'
import { db } from '../db/index'
import { auditLog, dunningCases, membershipApplications, members } from '../db/schema'
import { logger } from '../common/logger'
import { ldapConfig } from '../ldap'
import { getConfig } from '../config'
import { withLdap } from '../withLdap'
import { berlinDay } from './sepaMandate'
import { assertLdapTargetAllowed } from './ldapGuard'
import { isProtectedAccount } from './protectedAccounts'
import { entryHoldsMailbox } from './ldapMailbox'
import { getGroupDnsOfUid, getMemberGroupUids, removeUidFromGroup } from './ldapUserService'
import { getAuthentikState, setAuthentikActive } from './authentikLifecycle'
import { authentikEnabled } from './authentikRecovery'
import { storeAccountDeleted } from './auditLog'

/**
 * Deletes the LDAP account of a former member once the hand-over window is over
 * (docs/4-configuration.md, ACCOUNT_DELETE_*). The member record stays, only
 * its ldap_uid is cleared. authentik users are deactivated, never deleted.
 *
 *   off      nothing happens (default)
 *   report   counts only; writes nothing
 *   enforce  deletes at most maxPerRun accounts in 24 hours
 *
 * Accounts with a mailbox are never deleted: the lifecycle job's lock is all
 * that happens to them, the report counts them as `mailboxAccount`.
 *
 * Fail closed: an account is only deleted when every condition is positively
 * known; an LDAP error ends the run. Log lines carry counts only.
 */

export type AccountDeletionConfig = {
  mode: 'off' | 'report' | 'enforce'
  /** hand-over window: days after the membership end date; null = not decided */
  afterDays: number | null
  /** days the account must have been locked by the lifecycle job */
  minLockedDays: number
  /** deletions in any 24 hours, over all runs and processes */
  maxPerRun: number
}

/** A run gives up after this many failed accounts */
const MAX_FAILURES = 3
/** pg advisory lock: one deletion at a time, so the 24 hour limit holds across processes */
const DELETE_LOCK = 7403

/** Used by the report while no window is configured; enforce needs an explicit value */
const REPORT_WINDOW_DAYS = 180

const SKIP_REASONS = [
  'unclear',
  'windowOpen',
  'rejoined',
  'openDunning',
  'entryMissing',
  'protectedAccount',
  'reusedUid',
  'mailboxAccount',
  'notLockedByLifecycle',
  'lockTooYoung',
  'stillInMemberGroup',
  'authentikUnknown',
  'authentikMissing',
  'authentikActive',
] as const
type SkipReason = (typeof SKIP_REASONS)[number]

export type AccountDeletionResult = Record<SkipReason, number> & {
  mode: 'report' | 'enforce'
  windowDays: number
  /** linked member records with an end date before today */
  exited: number
  eligible: number
  deleted: number
  deferred: number
  failed: number
  authentikFailed: number
}

type Row = { id: number; ldapUid: string; startDate: string | null; endDate: string | null; entryUuid: string | null; emails: string[] }

type Context = {
  today: string
  windowDays: number
  minLockedDays: number
  now: Date
  keep: Set<string>
  /** lowercased emails of running memberships and open applications */
  activeEmails: Set<string>
  /** lowercased uids of running memberships */
  activeUids: Set<string>
  openDunning: Set<number>
  /** lowercased uid -> lifecycle locks that were not undone since, oldest first */
  locks: Map<string, Date[]>
}

type Verdict = { reason: SkipReason } | { reason: null; dn: string; uid: string }

const DAY_MS = 24 * 60 * 60 * 1000
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

const daysBefore = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10)

/** LDAP generalized time (or a Date from the client library) as a Berlin day, null when unreadable */
export function ldapDay(value: unknown): string | null {
  const v = Array.isArray(value) ? value[0] : value
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : berlinDay(v)
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(String(v ?? ''))
  if (!m) return null
  return berlinDay(new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!)))
}

export const emailsOf = (...values: Array<string | null | undefined>): string[] =>
  values.map((v) => v?.trim().toLowerCase()).filter((v): v is string => !!v)

type Reader = Pick<typeof db, 'select'>
type Active = { activeEmails: Set<string>; activeUids: Set<string> }

async function loadLocks(exec: Reader): Promise<Map<string, Date[]>> {
  const rows = await exec
    .select({ id: auditLog.id, createdAt: auditLog.createdAt, action: auditLog.action, details: auditLog.details })
    .from(auditLog)
    .where(inArray(auditLog.action, ['ACCOUNT_LIFECYCLE_LOCKED', 'ACCOUNT_LIFECYCLE_UNLOCKED']))
  const locks = new Map<string, Date[]>()
  for (const row of [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id)) {
    const uid = String(row.details?.['ldapUid'] ?? '').toLowerCase()
    if (!uid) continue
    if (row.action === 'ACCOUNT_LIFECYCLE_UNLOCKED') locks.delete(uid)
    else if (row.action === 'ACCOUNT_LIFECYCLE_LOCKED') locks.set(uid, [...(locks.get(uid) ?? []), row.createdAt])
  }
  return locks
}

async function loadRows(exec: Reader, now: Date): Promise<Active & { linked: Row[] }> {
  const today = berlinDay(now)
  const all = await exec
    .select({
      id: members.id,
      ldapUid: members.ldapUid,
      startDate: members.membershipStartDate,
      endDate: members.membershipEndDate,
      entryUuid: members.ldapEntryUuid,
      emailUniversity: members.emailUniversity,
      emailPrivate: members.emailPrivate,
    })
    .from(members)
  const open = await exec
    .select({ emailUniversity: membershipApplications.emailUniversity, emailPrivate: membershipApplications.emailPrivate })
    .from(membershipApplications)
    .where(inArray(membershipApplications.status, ['unconfirmed', 'pending']))

  const activeEmails = new Set<string>()
  const activeUids = new Set<string>()
  for (const r of all) {
    if (r.endDate && r.endDate < today) continue
    for (const e of emailsOf(r.emailUniversity, r.emailPrivate)) activeEmails.add(e)
    if (r.ldapUid) activeUids.add(r.ldapUid.toLowerCase())
  }
  for (const a of open) for (const e of emailsOf(a.emailUniversity, a.emailPrivate)) activeEmails.add(e)

  const linked = all
    .filter((r) => !!r.ldapUid)
    .map((r) => ({
      id: r.id,
      ldapUid: r.ldapUid as string,
      startDate: r.startDate,
      endDate: r.endDate,
      entryUuid: r.entryUuid,
      emails: emailsOf(r.emailUniversity, r.emailPrivate),
    }))
  return { linked, activeEmails, activeUids }
}

async function loadContext(exec: Reader, client: Client, config: AccountDeletionConfig, active: Active, now: Date): Promise<Context> {
  const memberDn = ldapConfig.memberDn
  // An unset or empty member group would make every account look locked
  if (!memberDn || (await getMemberGroupUids(client, memberDn)).size === 0) throw new Error('member group not usable')

  const keep = new Set<string>(ldapConfig.memberGroupKeepUids.map((u) => u.toLowerCase()))
  for (const dn of [ldapConfig.boardDn, ldapConfig.fieldLeaderDn]) {
    if (!dn) continue
    const uids = await getMemberGroupUids(client, dn)
    // An unreadable board or leader group would leave its members unprotected
    if (uids.size === 0) throw new Error('board or leader group not usable')
    for (const uid of uids) keep.add(uid.toLowerCase())
  }
  const dunning = await exec.select({ memberId: dunningCases.memberId }).from(dunningCases).where(eq(dunningCases.status, 'open'))

  return {
    today: berlinDay(now),
    windowDays: config.afterDays ?? REPORT_WINDOW_DAYS,
    minLockedDays: config.minLockedDays,
    now,
    keep,
    activeEmails: active.activeEmails,
    activeUids: active.activeUids,
    openDunning: new Set(dunning.map((d) => d.memberId)),
    locks: await loadLocks(exec),
  }
}

/** Why this account stays, or what to delete. Reads only; LDAP errors are thrown */
async function assess(client: Client, row: Row, ctx: Context): Promise<Verdict> {
  const end = row.endDate
  if (!end || !ISO_DAY.test(end) || (row.startDate && row.startDate > end)) return { reason: 'unclear' }
  if (end >= daysBefore(ctx.today, ctx.windowDays)) return { reason: 'windowOpen' }
  if (row.emails.some((e) => ctx.activeEmails.has(e)) || ctx.activeUids.has(row.ldapUid.toLowerCase())) return { reason: 'rejoined' }
  if (ctx.openDunning.has(row.id)) return { reason: 'openDunning' }

  const uid = row.ldapUid.toLowerCase()
  if (ctx.keep.has(uid) || (await isProtectedAccount(client, uid))) return { reason: 'protectedAccount' }
  let user
  try {
    user = await assertLdapTargetAllowed(client, row.ldapUid, 'system')
  } catch (err) {
    if (err instanceof HTTPException) return { reason: err.status === 404 ? 'entryMissing' : 'protectedAccount' }
    throw err
  }

  const { searchEntries } = await client.search(user.dn, {
    scope: 'base',
    filter: '(objectClass=*)',
    attributes: ['entryUUID', 'createTimestamp', 'mail', 'mailAlias'],
  })
  const entry = searchEntries[0]
  // The person may be back under a record with another address than the old one: the account's own counts too
  const held = [entry?.['mail'], entry?.['mailAlias']].flat().map((v) => String(v ?? ''))
  if (emailsOf(...held).some((e) => ctx.activeEmails.has(e))) return { reason: 'rejoined' }
  const created = ldapDay(entry?.['createTimestamp'])
  const entryUuid = String(entry?.['entryUUID'] ?? '')
  // Without both entryUUIDs it is not known that this is the entry that was linked
  if (!created || !row.entryUuid || !entryUuid) return { reason: 'unclear' }
  // An entry created after the member left, or another entry than the linked one, is someone else's
  if (created > end || entryUuid !== row.entryUuid) return { reason: 'reusedUid' }
  // The mailbox and its login stay, in every mode
  if (await entryHoldsMailbox(client, user.dn, getConfig().org.mailDomain)) return { reason: 'mailboxAccount' }

  // The latest lock counts: a restore by hand followed by a new lock starts the waiting time again
  const lock = (ctx.locks.get(uid) ?? []).filter((at) => berlinDay(at) > end).at(-1)
  if (!lock) return { reason: 'notLockedByLifecycle' }
  if (ctx.now.getTime() - lock.getTime() < ctx.minLockedDays * DAY_MS) return { reason: 'lockTooYoung' }

  const group = await getMemberGroupUids(client, ldapConfig.memberDn)
  if ([...group].some((u) => u.toLowerCase() === uid)) return { reason: 'stillInMemberGroup' }

  const ak = authentikEnabled() ? await getAuthentikState(user.uid) : null
  if (ak === null) return { reason: 'authentikUnknown' }
  // An empty answer can also mean a token that may not see the user, or another username
  if (ak === 'not_found') return { reason: 'authentikMissing' }
  if (ak === 'superuser') return { reason: 'protectedAccount' }
  if (ak === 'active') return { reason: 'authentikActive' }

  return { reason: null, dn: user.dn, uid: user.uid }
}

/** Read on a new, bound connection: a failed delete can leave the old one without its bind */
async function entryGone(dn: string): Promise<boolean> {
  try {
    return await withLdap(async (client) => {
      const { searchEntries } = await client.search(dn, { scope: 'base', filter: '(objectClass=*)', attributes: ['1.1'] })
      return searchEntries.length === 0
    })
  } catch (err) {
    return err instanceof NoSuchObjectError
  }
}

async function deletionsSince(exec: Reader, since: Date): Promise<number> {
  const rows = await exec
    .select({ action: auditLog.action, createdAt: auditLog.createdAt })
    .from(auditLog)
    .where(and(eq(auditLog.action, 'ACCOUNT_LIFECYCLE_DELETED'), gt(auditLog.createdAt, since)))
  return rows.filter((r) => r.action === 'ACCOUNT_LIFECYCLE_DELETED' && r.createdAt > since).length
}

/**
 * Deletes one account. Under a lock the 24 hour limit is counted, the member row
 * is locked and everything is read again. The cleared ldap_uid and the audit
 * entry are written before LDAP, in one transaction that a failing call undoes.
 * 'limit': the limit is reached; null: the account no longer qualifies.
 */
async function deleteAccount(
  client: Client,
  row: Row,
  config: AccountDeletionConfig,
  now: Date
): Promise<{ authentikFailed: boolean } | 'limit' | null> {
  const done = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${DELETE_LOCK}::int)`)
    if ((await deletionsSince(tx, new Date(now.getTime() - DAY_MS))) >= config.maxPerRun) return 'limit'
    const [current] = await tx.select({ ldapUid: members.ldapUid }).from(members).where(eq(members.id, row.id)).for('update')
    if (!current || current.ldapUid !== row.ldapUid) return null

    const fresh = await loadRows(tx, now)
    const freshRow = fresh.linked.find((r) => r.id === row.id)
    if (!freshRow) return null
    const ctx = await loadContext(tx, client, config, fresh, now)
    const verdict = await assess(client, freshRow, ctx)
    if (verdict.reason !== null) return null
    // Every group that still lists the uid, so a later account of that name inherits nothing
    const groups = await getGroupDnsOfUid(client, verdict.uid)

    await tx
      .update(members)
      .set({ ldapUid: null, updatedAt: now })
      .where(and(eq(members.id, row.id), eq(members.ldapUid, row.ldapUid)))
    await storeAccountDeleted(tx, row.id, { groups: groups.length }, now)
    for (const dn of groups) await removeUidFromGroup(client, dn, verdict.uid)
    try {
      await client.del(verdict.dn)
    } catch (err) {
      // Applied but answered with an error: finish, or the deletion would leave no trace
      if (!(await entryGone(verdict.dn))) throw err
    }
    return { uid: verdict.uid }
  })
  if (done === 'limit' || !done) return done

  logger.warn('AUDIT: account lifecycle deleted', { action: 'ACCOUNT_LIFECYCLE_DELETED', operator: 'system', timestamp: new Date().toISOString() })
  // Already inactive (checked above); again in case a sync switched it on meanwhile
  const res = await setAuthentikActive(done.uid, false)
  return { authentikFailed: res === 'forbidden' || res === 'error' }
}

export function accountDeletionConfig(): AccountDeletionConfig {
  return getConfig().accountDeletion
}

export type EligibleAccount = { uid: string; endDate: string }

/**
 * null when off; otherwise the counts, and in enforce mode the deletions as well.
 * `onEligible` gets the accounts that qualify, for the terminal only: never log them.
 */
export async function runAccountDeletion(
  config: AccountDeletionConfig = accountDeletionConfig(),
  now = new Date(),
  onEligible?: (accounts: EligibleAccount[]) => void
): Promise<AccountDeletionResult | null> {
  if (config.mode === 'off') return null
  const mode = config.mode
  if (mode === 'enforce' && (config.afterDays === null || !authentikEnabled() || !ldapConfig.boardDn || !getConfig().org.mailDomain)) {
    // Without the club's mail domain, a mailbox without the mail flag is not recognised
    throw new Error('account deletion needs a configured window, authentik, the board group and the mail domain')
  }

  return withLdap(async (client) => {
    const rows = await loadRows(db, now)
    const { linked } = rows
    const ctx = await loadContext(db, client, config, rows, now)
    const exited = linked.filter((r) => r.endDate && r.endDate < ctx.today)
    const result: AccountDeletionResult = {
      mode,
      windowDays: ctx.windowDays,
      exited: exited.length,
      eligible: 0,
      deleted: 0,
      deferred: 0,
      failed: 0,
      authentikFailed: 0,
      ...(Object.fromEntries(SKIP_REASONS.map((r) => [r, 0])) as Record<SkipReason, number>),
    }

    // Everything is assessed before the first write: an LDAP error here ends the run untouched
    const eligible: Row[] = []
    for (const row of exited) {
      const verdict = await assess(client, row, ctx)
      if (verdict.reason === null) eligible.push(row)
      else result[verdict.reason]++
    }
    result.eligible = eligible.length
    onEligible?.(eligible.map((r) => ({ uid: r.ldapUid, endDate: r.endDate as string })))

    if (mode === 'enforce') {
      let attempted = 0
      for (const row of eligible) {
        if (result.failed >= MAX_FAILURES) break
        try {
          // Its own connection: a broken one must not affect the next account
          const outcome = await withLdap((c) => deleteAccount(c, row, config, now))
          if (outcome === 'limit') break
          attempted++
          if (!outcome) continue
          result.deleted++
          if (outcome.authentikFailed) result.authentikFailed++
        } catch (err) {
          attempted++
          result.failed++
          logger.error('Account deletion failed for one account', { err: err instanceof Error ? err.name : 'error' })
        }
      }
      result.deferred = eligible.length - attempted
    }

    // Counts only, never ids or names
    logger.info(mode === 'report' ? 'Account deletion (report, nothing changed)' : 'Account deletion', { ...result })
    return result
  })
}
