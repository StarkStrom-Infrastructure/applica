// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { normalizeDn } from './dn'

/**
 * LDAP_MANAGED_GROUPS: the allow-list of groups that can be edited on /groups,
 * as `groupDN` or `groupDN|managerGroupDN`, semicolon-separated. Anything that
 * grants a right in Applica or elsewhere must never be on it: checked at start
 */

export type ManagedGroup = { name: string; dn: string; managerDn?: string }

/** A plain cn as the first RDN: no escapes, no multi-valued RDN */
const CN = /^\s*cn\s*=\s*([^,+=\\]+?)\s*,/i

const split = (value: string | undefined): string[] =>
  (value ?? '').split(';').map((g) => g.trim()).filter((g) => g.length > 0)

export function parseManagedGroups(value: string | undefined): ManagedGroup[] {
  return split(value).map((entry) => {
    const [dn = '', managerDn] = entry.split('|').map((part) => part.trim())
    return { name: CN.exec(dn)?.[1] ?? '', dn, ...(managerDn ? { managerDn } : {}) }
  })
}

type ManagedGroupEnv = {
  LDAP_MANAGED_GROUPS?: string | undefined
  LDAP_BASE_DN?: string | undefined
  LDAP_PEOPLE_OU?: string | undefined
  LDAP_LEADER_DN?: string | undefined
  LDAP_BOARD_DN?: string | undefined
  LDAP_MEMBER_GROUP_DN?: string | undefined
  LDAP_DEFAULT_GROUPS?: string | undefined
  LDAP_MEMBER_LIST_GROUPS?: string | undefined
  LDAP_PROTECTED_GROUPS?: string | undefined
  INSTRUCTION_CONFIRMER_GROUPS?: string | undefined
  AUTHENTIK_PROTECTED_GROUPS?: string | undefined
}

/** Why the configured list cannot be used; empty when it is fine or unset. Messages never repeat a value */
export function managedGroupProblems(env: ManagedGroupEnv): string[] {
  const entries = split(env.LDAP_MANAGED_GROUPS)
  if (entries.length === 0) return []
  const problems: string[] = []

  for (const name of ['LDAP_BOARD_DN', 'LDAP_MEMBER_GROUP_DN', 'LDAP_PROTECTED_GROUPS'] as const) {
    if (!env[name]?.trim()) problems.push(`needs ${name}`)
  }

  const groups = parseManagedGroups(env.LDAP_MANAGED_GROUPS)
  const base = normalizeDn(env.LDAP_BASE_DN ?? '')
  const people = `,${normalizeDn(env.LDAP_PEOPLE_OU || 'ou=people')},${base}`
  const reserved = new Set(
    [
      env.LDAP_LEADER_DN,
      env.LDAP_BOARD_DN,
      env.LDAP_MEMBER_GROUP_DN,
      ...split(env.LDAP_DEFAULT_GROUPS),
      ...split(env.LDAP_MEMBER_LIST_GROUPS),
      ...split(env.LDAP_PROTECTED_GROUPS),
      ...split(env.INSTRUCTION_CONFIRMER_GROUPS),
      // Who may manage a group is a right too: otherwise a manager adds managers
      ...groups.map((g) => g.managerDn),
    ]
      .filter((dn): dn is string => !!dn)
      .map(normalizeDn)
  )
  const authentikAdmins = new Set(split(env.AUTHENTIK_PROTECTED_GROUPS).map((n) => n.toLowerCase()))
  const names = new Set<string>()

  for (const [index, group] of groups.entries()) {
    const at = `entry ${index + 1}`
    const dn = normalizeDn(group.dn)
    const name = group.name.toLowerCase()
    if (entries[index]!.split('|').length > 2) problems.push(`${at}: expected groupDN or groupDN|managerGroupDN`)
    if (!name) problems.push(`${at}: the group DN must start with cn=<name>,`)
    if (!dn.endsWith(`,${base}`)) problems.push(`${at}: the group lies outside LDAP_BASE_DN`)
    if (dn.endsWith(people) || dn.includes(',ou=services,')) problems.push(`${at}: groups below the people or services tree cannot be managed`)
    if (reserved.has(dn)) problems.push(`${at}: this group grants rights (leader, board, member, default, list, protected, instructor or manager group)`)
    if (/admin/.test(name) || authentikAdmins.has(name)) problems.push(`${at}: admin groups cannot be managed`)
    if (group.managerDn && !/^[a-z][\w-]*=.+/i.test(group.managerDn)) problems.push(`${at}: the manager group is not a DN`)
    if (name && names.has(name)) problems.push(`${at}: two managed groups share one cn`)
    names.add(name)
  }
  return problems
}
