// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { LdapUser } from '../models/ldapUser'
import type { MemberIdentity } from './memberService'
import { normalizeSpecialCharacters } from '../common/util'

// Pure scoring and proposal logic, without LDAP or database access (tested without module mocks)

function normName(value: string | null | undefined): string {
  return normalizeSpecialCharacters(value ?? '').trim().toLowerCase()
}

/** The LDAP givenName must equal the member's first name (case/umlaut-insensitive) */
export function firstNameMatches(member: MemberIdentity, ldapUser: LdapUser): boolean {
  const first = normName(member.firstName)
  return first !== '' && first === normName(ldapUser.givenName)
}

/**
 * Generate proposed LDAP UID from member name
 * Format: first letter of firstName + lastName (lowercase)
 * Example: John Doe -> jdoe
 */
function generateProposedLdapUid(firstName: string, lastName: string): string {
  const firstLetter = firstName.charAt(0).toLowerCase()
  const lastNameLower = lastName.toLowerCase()
  return `${firstLetter}${lastNameLower}`
}

/**
 * Score how well an LDAP user matches a member
 * Higher score = better match
 */
export function scoreLdapUserMatch(member: MemberIdentity, ldapUser: LdapUser): number {
  // A differing first name is never a match (siblings share surname and initial)
  if (!firstNameMatches(member, ldapUser)) return 0

  let score = 0

  // Exact name match (best score)
  const lastNameMatches = normName(ldapUser.sn) === normName(member.lastName)
  if (lastNameMatches) {
    score += 100
  }

  // Partial name match (first name is guaranteed to match here)
  score += 40
  if (lastNameMatches) {
    score += 40
  }

  // Email match
  if (
    member.emailUniversity &&
    ldapUser.mail?.toLowerCase() === member.emailUniversity.toLowerCase()
  ) {
    score += 60
  }
  if (
    member.emailPrivate &&
    ldapUser.mail?.toLowerCase() === member.emailPrivate.toLowerCase()
  ) {
    score += 50
  }

  return score
}

/**
 * Find best matching LDAP user for a member
 * Returns the LDAP user with highest match score if score >= threshold
 */
export function findBestLdapMatch(
  member: MemberIdentity,
  ldapUsers: LdapUser[],
  threshold: number = 60
): LdapUser | null {
  const scored = ldapUsers.map((user) => ({
    user,
    score: scoreLdapUserMatch(member, user),
  }))

  const sorted = scored.sort((a, b) => b.score - a.score)
  const best = sorted[0]

  if (best && best.score >= threshold) {
    return best.user
  }

  return null
}

export type LdapUserProposal = {
  memberId: number
  membershipNumber: string | null
  firstName: string
  lastName: string
  email: string | null
  proposedUid: string
  proposedUser: LdapUser | null
  matchScore: number
  alternativeMatches: LdapUser[]
  isUnmatched: boolean
  reason?: string
}

/** The proposal for one member against the full list of LDAP users */
export function proposeFor(member: MemberIdentity, allLdapUsers: LdapUser[]): LdapUserProposal {
  const proposedUid = generateProposedLdapUid(member.firstName, member.lastName)

  // Find exact UID match first (fastest)
  const exactMatch = allLdapUsers.find(
    (u) => u.uid === proposedUid && firstNameMatches(member, u)
  )

  if (exactMatch) {
    return {
      memberId: member.id,
      membershipNumber: member.membershipNumber || null,
      firstName: member.firstName,
      lastName: member.lastName,
      email: member.emailUniversity || member.emailPrivate || null,
      proposedUid,
      proposedUser: exactMatch,
      matchScore: 100,
      alternativeMatches: [],
      isUnmatched: false,
    }
  }

  // If no exact match, find best match by name/email
  const bestMatch = findBestLdapMatch(member, allLdapUsers, 60)
  const matchScore = bestMatch
    ? allLdapUsers
        .map((u) => scoreLdapUserMatch(member, u))
        .reduce((max, score) => Math.max(max, score), 0)
    : 0

  // Get top 3 alternative matches
  const scored = allLdapUsers
    .filter((user) => firstNameMatches(member, user))
    .map((user) => ({
      user,
      score: scoreLdapUserMatch(member, user),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(1, 4) // Skip best, take next 3

  return {
    memberId: member.id,
    membershipNumber: member.membershipNumber || null,
    firstName: member.firstName,
    lastName: member.lastName,
    email: member.emailUniversity || member.emailPrivate || null,
    proposedUid,
    proposedUser: bestMatch || null,
    matchScore,
    alternativeMatches: scored.map((s) => s.user),
    isUnmatched: !bestMatch,
    reason: !bestMatch
      ? 'No matching LDAP user found by name or email'
      : undefined,
  }
}

const lower = (value: string | null | undefined): string => (value ?? '').trim().toLowerCase()

/** The LDAP mail is exactly one of the member's addresses */
export function emailMatchesExactly(member: MemberIdentity, ldapUser: LdapUser): boolean {
  const mail = lower(ldapUser.mail)
  return mail !== '' && (mail === lower(member.emailUniversity) || mail === lower(member.emailPrivate))
}

/**
 * The one LDAP user an unattended import may link: same first name, exactly
 * the member's mail address (a uid that merely looks right is not enough, uids
 * get reused) and not linked to another member. Name-only matches stay
 * proposals for a human; several candidates are ambiguous and link nothing.
 */
export function autoLinkTarget(
  member: MemberIdentity,
  proposal: LdapUserProposal,
  linkedUids: ReadonlySet<string>
): LdapUser | null {
  const candidates = new Map<string, LdapUser>()
  for (const user of [proposal.proposedUser, ...proposal.alternativeMatches]) {
    if (user && firstNameMatches(member, user) && normName(member.lastName) !== '' && normName(member.lastName) === normName(user.sn) && emailMatchesExactly(member, user) && !linkedUids.has(user.uid)) {
      candidates.set(user.uid, user)
    }
  }
  return candidates.size === 1 ? [...candidates.values()][0] : null
}
