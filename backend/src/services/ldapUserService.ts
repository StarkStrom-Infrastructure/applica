// SPDX-FileCopyrightText: 2025-2026 GoliathLabs and contributors <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-only
import { Client, Change, Attribute, BerWriter } from 'ldapts'
import { ldapConfig } from '../ldap'
import { logger } from '../common/logger'
import type { LdapUser, LdapUserUpdate, LdapUserFilter } from '../models/ldapUser'
import { escapeLdapFilter } from '../common/util'
import { db } from '../db/db'
import { members } from '../db/schema'
import { isNotNull, sql } from 'drizzle-orm'
import { berlinDay } from './sepaMandate'
import { isMailboxAccount } from './ldapMailbox'
import { getConfig } from '../config'
import { isProtectedAccount, ldapProtectedUids, modifyOwnEntry, ProtectedAccountError } from './protectedAccounts'

const PEOPLE_OU = `${ldapConfig.peopleOu},${ldapConfig.baseDn}`

/**
 * Parse LDAP entry into LdapUser object
 */
function parseLdapEntry(entry: any): LdapUser {
  const objectClass = Array.isArray(entry.objectClass)
    ? entry.objectClass
    : entry.objectClass
      ? [entry.objectClass]
      : undefined
  const rawMailEnabled = Array.isArray(entry.mailEnabled) ? entry.mailEnabled[0] : entry.mailEnabled
  const mailEnabled =
    typeof rawMailEnabled === 'string'
      ? rawMailEnabled.toLowerCase() === 'true'
      : typeof rawMailEnabled === 'boolean'
        ? rawMailEnabled
        : undefined

  return {
    dn: entry.dn || '',
    uid: Array.isArray(entry.uid) ? entry.uid[0] : entry.uid || '',
    mail: Array.isArray(entry.mail) ? entry.mail[0] : entry.mail || '',
    givenName: Array.isArray(entry.givenName) ? entry.givenName[0] : entry.givenName || '',
    sn: Array.isArray(entry.sn) ? entry.sn[0] : entry.sn || '',
    cn: Array.isArray(entry.cn) ? entry.cn[0] : entry.cn || '',
    objectClass,
    mailEnabled,
    mobile: Array.isArray(entry.mobile) ? entry.mobile[0] : entry.mobile,
    gecos: Array.isArray(entry.gecos) ? entry.gecos[0] : entry.gecos,
    homeDirectory: Array.isArray(entry.homeDirectory) ? entry.homeDirectory[0] : entry.homeDirectory,
    loginShell: Array.isArray(entry.loginShell) ? entry.loginShell[0] : entry.loginShell,
    uidNumber: Array.isArray(entry.uidNumber) ? entry.uidNumber[0] : entry.uidNumber,
    gidNumber: Array.isArray(entry.gidNumber) ? entry.gidNumber[0] : entry.gidNumber,
  }
}

/**
 * Build LDAP filter string from search criteria
 */
function buildSearchFilter(filter: LdapUserFilter): string {
  const filters: string[] = []

  if (filter.uid) {
    filters.push(`(uid=${escapeLdapFilter(filter.uid)})`)
  }

  if (filter.mail) {
    filters.push(`(mail=${escapeLdapFilter(filter.mail)})`)
  }

  if (filter.search) {
    const escaped = escapeLdapFilter(filter.search)
    filters.push(
      `(|(uid=*${escaped}*)(mail=*${escaped}*)(givenName=*${escaped}*)(sn=*${escaped}*))`
    )
  }

  // If no specific filters, get all users
  if (filters.length === 0) {
    return '(uid=*)'
  }

  // Multiple filters are AND'ed together
  if (filters.length === 1) {
    return filters[0]
  }

  return `(&${filters.join('')})`
}

/** Password Modify extended operation (RFC 3062) */
const PASSWORD_MODIFY_OID = '1.3.6.1.4.1.4203.1.11.1'

/**
 * Set the password of an entry with the Password Modify extended operation.
 * The cleartext goes to the server, which hashes it itself (olcPasswordHash,
 * ppolicy HashCleartext) and can enforce its quality rules; Applica never
 * builds a hash. Used for the initial password of a new user and for the
 * operator-set password of an existing one (ldapPassword.ts).
 */
export async function setUserPassword(client: Client, dn: string, password: string): Promise<void> {
  const writer = new BerWriter()
  writer.startSequence()
  writer.writeString(dn, 0x80) // userIdentity
  writer.writeString(password, 0x82) // newPasswd
  writer.endSequence()
  await client.exop(PASSWORD_MODIFY_OID, writer.buffer)
}

/**
 * Search for LDAP users
 */
export async function searchLdapUsers(client: Client, filter: LdapUserFilter): Promise<LdapUser[]> {
  const searchFilter = buildSearchFilter(filter)

  const { searchEntries } = await client.search(PEOPLE_OU, {
    scope: 'sub',
    filter: searchFilter,
    attributes: [
      'dn',
      'uid',
      'mail',
      'givenName',
      'sn',
      'cn',
      'objectClass',
      'mailEnabled',
      'mobile',
      'gecos',
      'homeDirectory',
      'loginShell',
      'uidNumber',
      'gidNumber',
    ],
    sizeLimit: filter.limit || 100,
  })

  return searchEntries.map(parseLdapEntry)
}

/**
 * Get a single LDAP user by UID
 */
export async function getLdapUserByUid(client: Client, uid: string): Promise<LdapUser | null> {
  const { searchEntries } = await client.search(PEOPLE_OU, {
    scope: 'sub',
    filter: `(uid=${escapeLdapFilter(uid)})`,
    attributes: [
      'dn',
      'uid',
      'mail',
      'givenName',
      'sn',
      'cn',
      'objectClass',
      'mailEnabled',
      'mobile',
      'gecos',
      'homeDirectory',
      'loginShell',
      'uidNumber',
      'gidNumber',
    ],
  })

  if (searchEntries.length === 0) {
    return null
  }

  return parseLdapEntry(searchEntries[0])
}

/**
 * The entryUUID of a person entry (operational attribute, stable for the
 * life of the entry, never reused); null if no such uid exists
 */
export async function getLdapEntryUuid(client: Client, uid: string): Promise<string | null> {
  const { searchEntries } = await client.search(PEOPLE_OU, {
    scope: 'sub',
    filter: `(uid=${escapeLdapFilter(uid)})`,
    attributes: ['entryUUID'],
    sizeLimit: 2,
  })
  const raw = searchEntries[0]?.['entryUUID']
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' && value ? value : null
}

/**
 * Update LDAP user attributes
 */
export async function updateLdapUser(
  client: Client,
  uid: string,
  update: Partial<LdapUserUpdate>,
  options: { keepMailboxMail?: boolean; signedInAs?: string } = {}
): Promise<LdapUser & { mailKept?: true }> {
  // First get the user to verify they exist
  const user = await getLdapUserByUid(client, uid)
  if (!user) {
    throw new Error(`User with uid ${uid} not found`)
  }

  const changes: Change[] = []
  let mailKept = false

  const toValues = (value: any): any[] => (Array.isArray(value) ? value : [value])

  const addReplace = (attr: string, value: any): void => {
    changes.push(
      new Change({
        operation: 'replace',
        modification: new Attribute({ type: attr, values: toValues(value) }),
      })
    )
  }

  const addDelete = (attr: string): void => {
    changes.push(
      new Change({
        operation: 'delete',
        modification: new Attribute({ type: attr, values: [] }),
      })
    )
  }

  if (update.mail) {
    // The member form must not move a mailbox account off its login address
    if (
      options.keepMailboxMail &&
      update.mail.trim().toLowerCase() !== user.mail.trim().toLowerCase() &&
      isMailboxAccount(user, getConfig().org.mailDomain)
    ) {
      logger.info('LDAP mail kept: mailbox account', { uid })
      mailKept = true
    } else {
      addReplace('mail', update.mail)
    }
  }

  if (update.givenName) {
    addReplace('givenName', update.givenName)
  }

  if (update.sn) {
    addReplace('sn', update.sn)
  }

  // Update mobile (can be removed if empty/null)
  if ('mobile' in update) {
    if (update.mobile === null || update.mobile === '') {
      if (user.mobile) {
        addDelete('mobile')
      }
    } else {
      addReplace('mobile', update.mobile)
    }
  }

  if (typeof update.mailEnabled === 'boolean') {
    const existing = Array.isArray(user.objectClass)
      ? user.objectClass
      : user.objectClass
        ? [user.objectClass]
        : []
    const hasMailClass = existing.includes('PostfixBookMailAccount')

    if (update.mailEnabled) {
      if (!hasMailClass) {
        addReplace('objectClass', [...existing, 'PostfixBookMailAccount'])
      }
      addReplace('mailEnabled', 'TRUE')
    } else if (hasMailClass) {
      addReplace('mailEnabled', 'FALSE')
    }
  }

  // Update common name based on given and surname
  if (update.givenName || update.sn) {
    const firstName = update.givenName || user.givenName
    const lastName = update.sn || user.sn
    const dnLower = user.dn.toLowerCase()
    if (dnLower.startsWith('cn=')) {
      logger.warn('Skipping cn update for entry with cn RDN', {
        uid,
        dn: user.dn,
      })
    } else {
      addReplace('cn', `${firstName} ${lastName}`)
    }
  }

  if (changes.length > 0) {
    await modifyOwnEntry(client, options.signedInAs, user.dn, changes)
  }

  const changedAttributes = changes
    .map((c: any) => Object.keys(c.modification || {})[0])
    .filter(Boolean)

  logger.info(`User ${uid} updated`, { modifications: changedAttributes })

  // Fetch and return updated user
  const updatedUser = await getLdapUserByUid(client, uid)
  if (!updatedUser) {
    throw new Error(`Failed to fetch updated user ${uid}`)
  }

  return mailKept ? { ...updatedUser, mailKept: true } : updatedUser
}
/** Every group that lists the uid as memberUid */
export async function getGroupDnsOfUid(client: Client, uid: string): Promise<string[]> {
  const { searchEntries } = await client.search(ldapConfig.baseDn, {
    scope: 'sub',
    filter: `(memberUid=${escapeLdapFilter(uid)})`,
    attributes: ['cn'],
  })
  return searchEntries.map((group) => group.dn)
}

/** Whether a groupOfNames or groupOfUniqueNames still lists the person entry of that uid */
export async function isListedByDn(client: Client, uid: string): Promise<boolean> {
  const dn = escapeLdapFilter(`uid=${uid},${PEOPLE_OU}`)
  const { searchEntries } = await client.search(ldapConfig.baseDn, {
    scope: 'sub',
    filter: `(|(member=${dn})(uniqueMember=${dn}))`,
    attributes: ['cn'],
  })
  return searchEntries.length > 0
}

/**
 * A deleted account leaves no memberUid behind: the next account of that name
 * would inherit its groups. The entry is gone already, so failures are only logged
 */
async function removeDeletedUidFromGroups(client: Client, uid: string): Promise<void> {
  try {
    // Another entry of that name keeps the memberships
    if (await getLdapUserByUid(client, uid)) return
    let failed = 0
    for (const dn of await getGroupDnsOfUid(client, uid)) {
      await removeUidFromGroup(client, dn, uid).catch(() => failed++)
    }
    if (failed > 0) logger.warn('Group memberships of a deleted LDAP user remain', { uid, failed })
  } catch (err) {
    logger.warn('Group memberships of a deleted LDAP user not checked', { uid, err: err instanceof Error ? err.name : 'error' })
  }
}

/** Delete the LDAP entry and its group memberships; database records stay */
export async function deleteLdapUserOnly(client: Client, uid: string): Promise<void> {
  const user = await getLdapUserByUid(client, uid)
  if (!user) {
    throw new Error(`User with uid ${uid} not found`)
  }

  await client.del(user.dn)
  logger.info(`User ${uid} deleted from LDAP`, { uid })
  await removeDeletedUidFromGroups(client, user.uid)
}

/**
 * Delete LDAP user by UID; a linked member goes with it through deleteMember,
 * so an open dunning case refuses the whole deletion instead of leaving a
 * member record that points at a name which is free again
 */
export async function deleteLdapUser(client: Client, uid: string): Promise<void> {
  const user = await getLdapUserByUid(client, uid)
  if (!user) {
    throw new Error(`User with uid ${uid} not found`)
  }

  // Before any database work: an admin is refused whatever their member record says
  if (await isProtectedAccount(client, user.uid)) throw new ProtectedAccountError()

  // A record stamped with another entry belonged to a predecessor of that name and stays
  const current = await getLdapEntryUuid(client, user.uid)
  const linked = (
    await db
      .select({ id: members.id, entry: members.ldapEntryUuid })
      .from(members)
      .where(sql`lower(${members.ldapUid}) = ${user.uid.toLowerCase()}`)
  ).filter((m) => !m.entry || !current || m.entry === current)
  if (linked.length === 0) return deleteLdapUserOnly(client, user.uid)

  // Imported here: memberService imports this module
  const { deleteMember } = await import('./memberService')
  for (const { id } of linked) await deleteMember(id)
}

/**
 * Delete multiple LDAP users (see deleteLdapUser)
 * Returns detailed report of successes and failures
 */
export async function deleteLdapUsersBatch(
  client: Client,
  uids: string[]
): Promise<{ successful: string[]; failed: Array<{ uid: string; error: string }> }> {
  const successful: string[] = []
  const failed: Array<{ uid: string; error: string }> = []

  for (const uid of uids) {
    try {
      const user = await getLdapUserByUid(client, uid)
      if (!user) {
        failed.push({ uid, error: 'User not found' })
        continue
      }
      await deleteLdapUser(client, user.uid)
      successful.push(user.uid)
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      failed.push({ uid, error })
      logger.warn(`Failed to delete user ${uid}`, { err: error })
    }
  }

  logger.info(`Batch delete completed`, {
    total: uids.length,
    successful: successful.length,
    failed: failed.length,
  })

  return { successful, failed }
}

/** Current memberUid values of the member group (one read) */
export async function getMemberGroupUids(client: Client, groupDn: string): Promise<Set<string>> {
  const { searchEntries } = await client.search(groupDn, {
    scope: 'base',
    filter: '(objectClass=*)',
    attributes: ['memberUid'],
  })
  const raw = searchEntries[0]?.['memberUid']
  const values = Array.isArray(raw) ? raw : raw ? [raw] : []
  return new Set(values.map(String))
}

export type MembershipStatus = {
  /** memberUid as stored in the group (used for the delete) */
  uid: string
  status: 'exited' | 'orphan'
  endDate: string | null
}

/**
 * Status of one group uid from its members row (null = no row), or null when
 * it must stay: active member, board / field leader, or on the keep list.
 * End date today still counts as active.
 */
function classify(uid: string, found: boolean, endDate: string | null, today: string, keep: Set<string>): MembershipStatus | null {
  if (found) return endDate && endDate < today ? { uid, status: 'exited', endDate } : null
  return keep.has(uid.toLowerCase()) ? null : { uid, status: 'orphan', endDate: null }
}

/** Uids that never count as orphan: board, field leaders (own groups) and LDAP_MEMBER_GROUP_KEEP_UIDS, lowercased */
async function getKeepUids(client: Client): Promise<Set<string>> {
  const keep = new Set<string>([...ldapConfig.memberGroupKeepUids, ...(await ldapProtectedUids(client))])
  for (const dn of [ldapConfig.boardDn, ldapConfig.fieldLeaderDn]) {
    if (!dn) continue
    for (const uid of await getMemberGroupUids(client, dn)) keep.add(uid.toLowerCase())
  }
  return keep
}

/**
 * Candidates for removal from the member group, keyed by lowercased uid
 * (members.ldap_uid and memberUid are compared case-insensitively). Few
 * queries in all: group reads and one members query, no per-user lookups.
 * exited = linked member whose membership_end_date lies before today (Europe/Berlin);
 * orphan = in the group without any linked member row (not board / leader / kept).
 */
export async function getMembershipCandidates(
  client: Client,
  groupDn: string,
  now = new Date(),
  knownGroupUids?: Set<string>
): Promise<Map<string, MembershipStatus>> {
  const [groupUids, rows, keep] = await Promise.all([
    knownGroupUids ?? getMemberGroupUids(client, groupDn),
    db
      .select({ ldapUid: members.ldapUid, endDate: members.membershipEndDate })
      .from(members)
      .where(isNotNull(members.ldapUid)),
    getKeepUids(client),
  ])
  const today = berlinDay(now)
  const byUid = new Map(rows.map((r) => [(r.ldapUid as string).toLowerCase(), r.endDate]))
  const result = new Map<string, MembershipStatus>()
  for (const uid of groupUids) {
    const key = uid.toLowerCase()
    const status = classify(uid, byUid.has(key), byUid.get(key) ?? null, today, keep)
    if (status) result.set(key, status)
  }
  return result
}

/** Fresh status of one uid right before its removal (closes the race with a member update) */
export async function getMembershipStatus(
  client: Client,
  uid: string,
  now = new Date()
): Promise<MembershipStatus | null> {
  const rows = await db
    .select({ ldapUid: members.ldapUid, endDate: members.membershipEndDate })
    .from(members)
    .where(sql`lower(${members.ldapUid}) = ${uid.toLowerCase()}`)
  return classify(uid, rows.length > 0, rows[0]?.endDate ?? null, berlinDay(now), await getKeepUids(client))
}
/**
 * Remove memberUid from the member group (only that group). Already removed
 * counts as success (the server answers noSuchAttribute / noSuchObject for the value).
 */
export async function removeUidFromGroup(client: Client, groupDn: string, uid: string): Promise<void> {
  try {
    await client.modify(
      groupDn,
      new Change({ operation: 'delete', modification: new Attribute({ type: 'memberUid', values: [uid] }) })
    )
  } catch (err) {
    const message = err instanceof Error ? `${err.name} ${err.message}` : String(err)
    if (/NoSuchAttribute|noSuchAttribute|no such attribute/i.test(message)) return
    throw err
  }
}

/**
 * Removes the uid from every LDAP_MEMBER_LIST_GROUPS group (they follow the
 * member group). Matches the stored memberUid case-insensitively; not present
 * counts as success. A failing group never throws: it is counted and logged
 * with the group DN only.
 */
export async function removeUidFromListGroups(client: Client, uid: string): Promise<{ removed: number; failed: number }> {
  let removed = 0
  let failed = 0
  for (const dn of ldapConfig.memberListGroups) {
    try {
      const stored = [...(await getMemberGroupUids(client, dn))].find((u) => u.toLowerCase() === uid.toLowerCase())
      if (stored) {
        await removeUidFromGroup(client, dn, stored)
        removed++
      }
    } catch (err) {
      failed++
      logger.warn('Failed to remove uid from member list group', { groupDn: dn, err: err instanceof Error ? err.name : 'error' })
    }
  }
  return { removed, failed }
}

/** Adds the uid to a group; already present counts as success */
export async function addUidToGroup(client: Client, groupDn: string, uid: string): Promise<void> {
  try {
    await client.modify(
      groupDn,
      new Change({ operation: 'add', modification: new Attribute({ type: 'memberUid', values: [uid] }) })
    )
  } catch (err) {
    const message = err instanceof Error ? `${err.name} ${err.message}` : String(err)
    if (/TypeOrValueExists|AttributeOrValueExists|already exists/i.test(message)) return
    throw err
  }
}
