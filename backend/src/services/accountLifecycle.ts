// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Client } from 'ldapts'
import { isNotNull } from 'drizzle-orm'
import { db } from '../db/index'
import { members } from '../db/schema'
import { logger } from '../common/logger'
import { ldapConfig } from '../ldap'
import { getConfig } from '../config'
import { withLdap } from '../withLdap'
import { berlinDay } from './sepaMandate'
import { assertLdapTargetAllowed } from './ldapGuard'
import { isProtectedAccount } from './protectedAccounts'
import { getLdapEntryUuid, getLdapUserByUid, getMemberGroupUids, getMembershipStatus, removeUidFromGroup, removeUidFromListGroups, addUidToGroup } from './ldapUserService'
import { listActiveAuthentikAccounts, setAuthentikActive, type AuthentikAccount } from './authentikLifecycle'
import { authentikEnabled } from './authentikRecovery'
import { useAuditLog } from './auditLog'

/**
 * Accounts of former and dormant members (docs/6-membership-application.md).
 * ACCOUNT_LIFECYCLE_MODE, off unless configured:
 *
 *   off      nothing happens (default)
 *   report   counts only (log line, no ids, no names); writes nothing
 *   enforce  locks the accounts of members who left more than
 *            ACCOUNT_LIFECYCLE_GRACE_DAYS ago: removed from the member group
 *            and set inactive in authentik. Never deletes. At most MAX_LOCKS
 *            per run, the rest is reported as deferred.
 *
 * Dormant accounts (active in authentik, never or long ago logged in, no
 * active membership) are only counted for now.
 * Never touched: board, field leaders, LDAP_MEMBER_GROUP_KEEP_UIDS, superusers
 * and everything outside the people tree.
 * Rollback: unlockAccount(uid) / `bun run db:account-lifecycle rollback <uid>`
 * (group again, authentik active). Deleting comes in a later step.
 */

type AccountLifecycleMode = 'off' | 'report' | 'enforce'

export type AccountLifecycleConfig = { mode: AccountLifecycleMode; graceDays: number; dormantMonths: number }

const MAX_LOCKS = 25

export type AccountLifecycleReport = {
  mode: AccountLifecycleMode
  /** members whose end date is more than graceDays ago and who have a linked uid */
  exited: number
  /** ... with the uid still in the member group */
  exitedInGroup: number
  /** ... with an active authentik user (null: authentik not configured or unreachable) */
  exitedAuthentikActive: number | null
  /** exited and at least one of the two above: would be locked */
  toLock: number
  /** exited but left alone (board, leader, kept, outside the people tree, uid now another entry) */
  protectedAccounts: number
  /** active authentik users without an active membership, never logged in, joined > dormantMonths ago */
  dormantNeverLoggedIn: number | null
  /** ... last login more than dormantMonths ago */
  dormantStaleLogin: number | null
}

export type AccountLifecycleResult = AccountLifecycleReport & { locked: number; deferred: number; failed: number }

export type LifecycleInput = {
  today: string
  graceDays: number
  dormantMonths: number
  now: Date
  rows: Array<{ ldapUid: string; endDate: string | null }>
  groupUids: Set<string>
  keep: Set<string>
  /** lowercased uids that exist as people-tree accounts and are not board or leader (the guard said yes) */
  allowed: Set<string>
  authentik: AuthentikAccount[] | null
}

const addDays = (day: string, days: number): string => {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

const monthsAgo = (now: Date, months: number): Date => {
  const d = new Date(now)
  d.setUTCMonth(d.getUTCMonth() - months)
  return d
}

/** Pure classification: who would be locked, and the counts of the report */
export function classifyAccounts(input: LifecycleInput): { report: Omit<AccountLifecycleReport, 'mode'>; toLock: string[] } {
  const cutoff = addDays(input.today, -input.graceDays)
  const group = new Set([...input.groupUids].map((u) => u.toLowerCase()))
  const active = input.authentik ? new Map(input.authentik.map((a) => [a.username.toLowerCase(), a])) : null

  let exited = 0
  let exitedInGroup = 0
  let exitedAk = 0
  let protectedAccounts = 0
  const toLock: string[] = []
  const exitedUids = new Set<string>()
  const activeMembers = new Set<string>()

  for (const row of input.rows) {
    const uid = row.ldapUid.toLowerCase()
    if (!row.endDate || row.endDate >= input.today) {
      activeMembers.add(uid)
      continue
    }
    if (row.endDate >= cutoff) {
      // Left, but still inside the grace period: counts as a member for the dormant check
      activeMembers.add(uid)
      continue
    }
    exited++
    exitedUids.add(uid)
    if (input.keep.has(uid) || !input.allowed.has(uid)) {
      protectedAccounts++
      continue
    }
    const inGroup = group.has(uid)
    const ak = active?.has(uid) ?? false
    if (inGroup) exitedInGroup++
    if (ak) exitedAk++
    if (inGroup || ak) toLock.push(uid)
  }

  let never: number | null = null
  let stale: number | null = null
  if (input.authentik) {
    never = 0
    stale = 0
    const limit = monthsAgo(input.now, input.dormantMonths)
    for (const a of input.authentik) {
      const uid = a.username.toLowerCase()
      if (a.isSuperuser || input.keep.has(uid) || activeMembers.has(uid) || exitedUids.has(uid)) continue
      // Linked accounts of exited members are handled above; unlinked ones are the dormant pool
      if (a.dateJoined && a.dateJoined > limit) continue
      if (!a.lastLogin) never++
      else if (a.lastLogin < limit) stale++
    }
  }

  return {
    report: {
      exited,
      exitedInGroup,
      exitedAuthentikActive: active ? exitedAk : null,
      toLock: toLock.length,
      protectedAccounts,
      dormantNeverLoggedIn: never,
      dormantStaleLogin: stale,
    },
    toLock,
  }
}

async function gather(client: Client, config: AccountLifecycleConfig, now: Date): Promise<LifecycleInput & { stored: Map<string, string> }> {
  const rows = (
    await db
      .select({ ldapUid: members.ldapUid, endDate: members.membershipEndDate, entryUuid: members.ldapEntryUuid })
      .from(members)
      .where(isNotNull(members.ldapUid))
  ).map((r) => ({ ldapUid: r.ldapUid as string, endDate: r.endDate, entryUuid: r.entryUuid }))

  const groupDn = ldapConfig.memberDn
  const groupUids = groupDn ? await getMemberGroupUids(client, groupDn) : new Set<string>()
  const keep = new Set<string>(ldapConfig.memberGroupKeepUids)
  for (const dn of [ldapConfig.boardDn, ldapConfig.fieldLeaderDn]) {
    if (dn) for (const uid of await getMemberGroupUids(client, dn)) keep.add(uid.toLowerCase())
  }

  const today = berlinDay(now)
  const authentik = authentikEnabled() ? await listActiveAuthentikAccounts() : null

  // The people-tree guard only for the exited ones (few): board and leader are in `keep` already
  const allowed = new Set<string>()
  const stored = new Map<string, string>()
  const cutoff = addDays(today, -config.graceDays)
  for (const r of rows) {
    if (!r.endDate || r.endDate >= cutoff) continue
    // Outside the try: when admins cannot be told apart the run ends, nothing is locked
    if (await isProtectedAccount(client, r.ldapUid)) continue
    try {
      const user = await assertLdapTargetAllowed(client, r.ldapUid, 'system')
      // A reused uid: the entry behind it is not the linked one and belongs to someone else
      if (r.entryUuid && (await getLdapEntryUuid(client, r.ldapUid)) !== r.entryUuid) continue
      allowed.add(r.ldapUid.toLowerCase())
      stored.set(r.ldapUid.toLowerCase(), user.uid)
    } catch {
      // gone from LDAP, outside the people tree or protected: not allowed
    }
  }
  return { today, graceDays: config.graceDays, dormantMonths: config.dormantMonths, now, rows, groupUids, keep, allowed, authentik, stored }
}

export function accountLifecycleConfig(): AccountLifecycleConfig {
  return getConfig().accountLifecycle
}

/** null when off; otherwise the report, and in enforce mode the locks as well */
export async function runAccountLifecycle(
  config: AccountLifecycleConfig = accountLifecycleConfig(),
  now = new Date()
): Promise<AccountLifecycleResult | null> {
  if (config.mode === 'off') return null

  return withLdap(async (client) => {
    const input = await gather(client, config, now)
    const { report, toLock } = classifyAccounts(input)
    const result: AccountLifecycleResult = { mode: config.mode, ...report, locked: 0, deferred: 0, failed: 0 }

    if (config.mode === 'enforce') {
      // Authentik unreachable: nothing is locked half (the group would go, the account stay)
      if (authentikEnabled() && input.authentik === null) {
        logger.warn('Account lifecycle: authentik unreachable, nothing locked')
        result.failed = toLock.length
      } else {
        const batch = toLock.slice(0, MAX_LOCKS)
        result.deferred = toLock.length - batch.length
        for (const uid of batch) {
          try {
            const outcome = await lockAccount(client, input.stored.get(uid) ?? uid, now)
            if (outcome) result.locked++
          } catch {
            result.failed++
          }
        }
      }
    }

    // Counts only, never ids or names
    logger.info(config.mode === 'report' ? 'Account lifecycle (report, nothing changed)' : 'Account lifecycle', { ...result })
    return result
  })
}

/** Locks one account; false when the member row changed meanwhile (rejoined, end date moved) */
export async function lockAccount(client: Client, uid: string, now: Date): Promise<boolean> {
  const status = await getMembershipStatus(client, uid, now)
  if (!status || status.status !== 'exited') return false
  const groupDn = ldapConfig.memberDn
  let group = false
  const storedInGroup = groupDn ? [...(await getMemberGroupUids(client, groupDn))].find((u) => u.toLowerCase() === uid.toLowerCase()) : undefined
  if (groupDn && storedInGroup) {
    await removeUidFromGroup(client, groupDn, storedInGroup)
    group = true
  }
  // Groups that follow the member group: a failure there never blocks the lock
  const lists = await removeUidFromListGroups(client, uid)
  if (lists.failed > 0) logger.warn('Account lifecycle: member list groups not fully cleaned', { failed: lists.failed })
  let authentik = false
  if (authentikEnabled()) {
    const res = await setAuthentikActive(uid, false)
    if (res === 'forbidden' || res === 'error') throw new Error('authentik not changed')
    authentik = res === 'changed'
  }
  useAuditLog().logAccountLifecycle('locked', uid, { group, authentik })
  return group || authentik
}

/** Rollback of lockAccount: back into the member group, authentik active again */
export async function unlockAccount(uid: string, operatorUid = 'system'): Promise<{ group: boolean; authentik: boolean }> {
  return withLdap(async (client) => {
    const user = await getLdapUserByUid(client, uid)
    if (!user) throw new Error('LDAP account not found')
    const groupDn = ldapConfig.memberDn
    let group = false
    if (groupDn) {
      await addUidToGroup(client, groupDn, user.uid)
      group = true
    }
    for (const dn of ldapConfig.memberListGroups) await addUidToGroup(client, dn, user.uid)
    let authentik = false
    if (authentikEnabled()) authentik = (await setAuthentikActive(user.uid, true)) === 'changed'
    useAuditLog().logAccountLifecycle('unlocked', user.uid, { group, authentik }, operatorUid)
    return { group, authentik }
  })
}
