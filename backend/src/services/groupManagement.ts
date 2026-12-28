// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { NoSuchObjectError, type Client } from 'ldapts'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { ldapConfig } from '../ldap'
import type { ManagedGroup } from '../common/managedGroups'
import { isBoardMember, isGroupMember } from '../middleware/auth'
import { escapeLdapFilter } from '../common/util'
import { withLdap } from '../withLdap'
import { logger } from '../common/logger'
import { addUidToGroup, getLdapUserByUid, getMemberGroupUids, removeUidFromGroup } from './ldapUserService'
import { assertLdapTargetAllowed } from './ldapGuard'
import { useAuditLog } from './auditLog'

/**
 * Membership of the groups in LDAP_MANAGED_GROUPS, nothing else. Every call
 * checks the operator against the one group it touches, fresh from LDAP
 */

export const groupManagementEnabled = (): boolean => ldapConfig.managedGroups.length > 0

// Refusals are written to the audit log in one place, routes/groups.ts
const refuse = (message: string): HTTPException => new HTTPException(StatusCodes.FORBIDDEN, { message })

const isMissing = (err: unknown): boolean => err instanceof NoSuchObjectError || (err as Error)?.name === 'NoSuchObjectError'

/** A manager group that does not exist has no managers: it must not break the other groups */
async function manages(operatorUid: string, group: ManagedGroup, isBoard: boolean): Promise<boolean> {
  if (isBoard) return true
  if (!group.managerDn) return false
  try {
    return await isGroupMember(group.managerDn, operatorUid)
  } catch (err) {
    if (!isMissing(err)) throw err
    logger.error('The manager group of a managed group does not exist', { group: group.name })
    return false
  }
}

/** Only posixGroup (memberUid). One that lists members by DN would not change what services see */
async function assertSupportedGroup(group: ManagedGroup): Promise<void> {
  const classes = await withLdap(async (client) => {
    const { searchEntries } = await client.search(group.dn, { scope: 'base', filter: '(objectClass=*)', attributes: ['objectClass'] })
    return [searchEntries[0]?.['objectClass']].flat().map((c) => String(c).toLowerCase())
  })
  if (!classes.includes('posixgroup') || classes.includes('groupofnames') || classes.includes('groupofuniquenames')) {
    logger.error('A managed group is not a plain posixGroup', { group: group.name })
    throw new HTTPException(StatusCodes.CONFLICT, { message: 'This group type is not supported' })
  }
}

export async function listManageableGroups(operatorUid: string): Promise<ManagedGroup[]> {
  const isBoard = await isBoardMember(operatorUid)
  const result: ManagedGroup[] = []
  for (const group of ldapConfig.managedGroups) {
    if (await manages(operatorUid, group, isBoard)) result.push(group)
  }
  return result
}

/** The managed group of that name, if the operator may manage it: 404 / 403 otherwise */
export async function requireManagedGroup(operatorUid: string, name: string): Promise<ManagedGroup> {
  const group = ldapConfig.managedGroups.find((g) => g.name.toLowerCase() === name.toLowerCase())
  if (!group) throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'No such managed group' })
  if (!(await manages(operatorUid, group, await isBoardMember(operatorUid)))) {
    throw refuse('You cannot manage this group')
  }
  await assertSupportedGroup(group)
  return group
}

/** Members with the name of their account; `name` is empty for a uid without a person entry */
export async function listGroupMembers(client: Client, group: ManagedGroup): Promise<Array<{ uid: string; name: string }>> {
  const uids = [...(await getMemberGroupUids(client, group.dn))]
  const names = new Map<string, string>()
  // Only the members, in small filters: the directory's size limit applies to the bind account
  for (let i = 0; i < uids.length; i += 100) {
    const { searchEntries } = await client.search(`${ldapConfig.peopleOu},${ldapConfig.baseDn}`, {
      scope: 'sub',
      filter: `(|${uids.slice(i, i + 100).map((uid) => `(uid=${escapeLdapFilter(uid)})`).join('')})`,
      attributes: ['uid', 'cn'],
    })
    for (const entry of searchEntries) names.set(String([entry['uid']].flat()[0]).toLowerCase(), String([entry['cn']].flat()[0] ?? ''))
  }
  return uids
    .map((uid) => ({ uid, name: names.get(uid.toLowerCase()) ?? '' }))
    .sort((a, b) => (a.name || a.uid).localeCompare(b.name || b.uid))
}

const storedUid = (uids: Set<string>, uid: string): string | undefined =>
  [...uids].find((u) => u.toLowerCase() === uid.toLowerCase())

/** false: the person was in the group already */
export async function addGroupMember(client: Client, group: ManagedGroup, uid: string, operatorUid: string): Promise<boolean> {
  // Nobody grants themselves access, the board included
  if (uid.toLowerCase() === operatorUid.toLowerCase()) {
    throw refuse('You cannot add yourself to a group')
  }
  const target = await assertLdapTargetAllowed(client, uid, operatorUid)
  if (target.uid.toLowerCase() === operatorUid.toLowerCase()) {
    throw refuse('You cannot add yourself to a group')
  }
  if (!storedUid(await getMemberGroupUids(client, ldapConfig.memberDn), target.uid)) {
    throw new HTTPException(StatusCodes.CONFLICT, { message: 'Only current members can be added to a group' })
  }
  if (storedUid(await getMemberGroupUids(client, group.dn), target.uid)) return false

  await addUidToGroup(client, group.dn, target.uid)
  useAuditLog().logLdapGroupMember('added', group.name, target.uid, operatorUid)
  return true
}

/** false: the uid was not in the group */
export async function removeGroupMember(client: Client, group: ManagedGroup, uid: string, operatorUid: string): Promise<boolean> {
  const stored = storedUid(await getMemberGroupUids(client, group.dn), uid)
  if (!stored) return false
  // Without a person entry it may be a service account listed here: board only
  const person = await getLdapUserByUid(client, stored)
  if (person) await assertLdapTargetAllowed(client, stored, operatorUid)
  else if (!(await isBoardMember(operatorUid))) {
    throw refuse('Only the board can remove an entry without a person account')
  }

  await removeUidFromGroup(client, group.dn, stored)
  useAuditLog().logLdapGroupMember('removed', group.name, stored, operatorUid)
  return true
}
