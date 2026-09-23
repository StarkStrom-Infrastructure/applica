import { Client } from 'ldapts'
import type { LdapUser } from '../models/ldapUser'
import type { MemberIdentity } from './memberService'
import * as ldapUserService from './ldapUserService'
import { logger } from '../common/logger'
import { db } from '../db'
import { members } from '../db/schema'
import { eq } from 'drizzle-orm'
import { getLdapClient, safeUnbind } from '../ldap'

/**
 * Generate proposed LDAP UID from member name
 * Format: first letter of firstName + lastName (lowercase)
 * Example: Erika Mustermann -> emustermann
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
function scoreLdapUserMatch(member: MemberIdentity, ldapUser: LdapUser): number {
  let score = 0

  // Exact name match (best score)
  if (
    ldapUser.givenName?.toLowerCase() === member.firstName?.toLowerCase() &&
    ldapUser.sn?.toLowerCase() === member.lastName?.toLowerCase()
  ) {
    score += 100
  }

  // Partial name match
  if (ldapUser.givenName?.toLowerCase() === member.firstName?.toLowerCase()) {
    score += 40
  }
  if (ldapUser.sn?.toLowerCase() === member.lastName?.toLowerCase()) {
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
function findBestLdapMatch(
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

/**
 * Propose LDAP user links for a list of members
 * Returns proposals with best matches and alternatives
 */
export async function proposeLdapLinks(
  client: Client,
  members: MemberIdentity[]
): Promise<LdapUserProposal[]> {
  try {
    // Get all LDAP users once
    const allLdapUsers = await ldapUserService.searchLdapUsers(client, {
      limit: 1000,
    })

    const proposals: LdapUserProposal[] = members.map((member) => {
      const proposedUid = generateProposedLdapUid(member.firstName, member.lastName)

      // Find exact UID match first (fastest)
      const exactMatch = allLdapUsers.find((u) => u.uid === proposedUid)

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
    })

    logger.info('Generated LDAP link proposals', {
      total: proposals.length,
      matched: proposals.filter((p) => !p.isUnmatched).length,
      unmatched: proposals.filter((p) => p.isUnmatched).length,
    })

    return proposals
  } catch (err) {
    logger.error('Failed to generate LDAP link proposals', { err })
    throw new Error('Failed to generate LDAP link proposals', { cause: err })
  }
}

/**
 * Bulk link members to LDAP users with mail synchronization
 * Links array of { memberId, ldapUid } pairs and syncs member email to LDAP
 */
export async function bulkLinkMembers(
  membersToLink: Array<{ memberId: number; ldapUid: string }>
): Promise<{ linked: number; failed: Array<{ memberId: number; error: string }> }> {
  const linked: number[] = []
  const failed: Array<{ memberId: number; error: string }> = []
  let client: Client | null = null

  try {
    // Get LDAP client once for all updates
    client = await getLdapClient()
  } catch (err) {
    // LDAP not available, continue with DB linking only
    logger.warn('LDAP client unavailable for mail sync', { err })
  }

  for (const { memberId, ldapUid } of membersToLink) {
    try {
      // Get member to retrieve email
      const memberResult = await db
        .select()
        .from(members)
        .where(eq(members.id, memberId))
        .limit(1)

      const member = memberResult[0]
      if (!member) {
        throw new Error('Member not found')
      }

      // Update member with LDAP UID
      const result = await db
        .update(members)
        .set({ ldapUid, updatedAt: new Date() })
        .where(eq(members.id, memberId))
        .returning()

      if (result.length > 0) {
        linked.push(memberId)
        logger.info('Member linked to LDAP user', { memberId, ldapUid })
        // Note: LDAP attributes are NOT synced during auto-linking to avoid overwriting
        // existing LDAP data (e.g., ExampleClub mail). Manual sync can be done in the
        // admin UI if needed.
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      failed.push({
        memberId,
        error: message,
      })
      logger.warn('Failed to link member to LDAP user', {
        memberId,
        ldapUid,
        error: message,
      })
    }
  }

  // Clean up LDAP client (safeUnbind already no-ops on undefined and catches/logs internally)
  await safeUnbind(client ?? undefined)

  return {
    linked: linked.length,
    failed,
  }
}


