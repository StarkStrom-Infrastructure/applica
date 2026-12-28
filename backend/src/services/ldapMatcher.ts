// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { Client } from 'ldapts'
import type { MemberIdentity } from './memberService'
import * as ldapUserService from './ldapUserService'
import { logger } from '../common/logger'
import { db } from '../db'
import { members } from '../db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import { isUniqueViolation } from '../db/errors'
import { getLdapClient, safeUnbind } from '../ldap'
import {
  findBestLdapMatch,
  firstNameMatches,
  proposeFor,
  scoreLdapUserMatch,
  type LdapUserProposal,
} from './ldapMatchScore'

export { findBestLdapMatch, firstNameMatches, proposeFor, scoreLdapUserMatch }
export type { LdapUserProposal }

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

    const proposals = members.map((member) => proposeFor(member, allLdapUsers))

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

      // Only an unlinked member, and only a uid nobody holds (unique index)
      let result
      try {
        result = await db
          .update(members)
          .set({
            ldapUid,
            ldapEntryUuid: client ? await ldapUserService.getLdapEntryUuid(client, ldapUid).catch(() => null) : null,
            updatedAt: new Date(),
          })
          .where(and(eq(members.id, memberId), isNull(members.ldapUid)))
          .returning()
      } catch (err) {
        if (isUniqueViolation(err)) throw new Error('This LDAP user is already linked to another member', { cause: err })
        throw err
      }
      if (result.length === 0) {
        throw new Error('Member is already linked to an LDAP user')
      }

      if (result.length > 0) {
        linked.push(memberId)
        logger.info('Member linked to LDAP user', { memberId, ldapUid })
        // Note: LDAP attributes are NOT synced during auto-linking to avoid overwriting
        // existing LDAP data (e.g., club mail). Manual sync can be done in the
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


