// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Composable for audit logging of sensitive operations
 * Logs all administrative and sensitive user actions for compliance and security monitoring
 *
 * Every event is written as a log line and as a row of `audit_log` (the
 * container logs are size-limited). The row holds ids, counts and field names
 * only - never IBAN/BIC, names, emails or tokens. A failing insert is logged
 * (without the payload) and never breaks the action being audited.
 *
 * Usage:
 * const auditLog = useAuditLog()
 * auditLog.logMemberCreated(memberId, operatorUid, memberData)
 * auditLog.logMemberDeleted(memberId, operatorUid)
 * auditLog.logAuthenticationAttempt(username, success)
 */

import { logger } from '../common/logger'
import { currentRequestId } from '../common/requestContext'
import { db } from '../db/db'
import { and, desc, eq, gte, lt, sql } from 'drizzle-orm'
import { auditLog } from '../db/schema'

/** Every action that is stored in audit_log (the list filter accepts only these) */
export const AUDIT_ACTIONS = [
  'ACCESS_DENIED',
  'ACCOUNT_LIFECYCLE_DELETED',
  'ACCOUNT_LIFECYCLE_LOCKED',
  'ACCOUNT_LIFECYCLE_UNLOCKED',
  'APPLICATION_BANK_DETAILS_READ',
  'AUTH_FAILED',
  // Historic: written by the removed member IBAN export; old rows stay readable
  'BANK_DETAILS_EXPORTED',
  'DUNNING_MANUAL_DELETED',
  'DUNNING_MANUAL_RECORDED',
  'DUNNING_MANUAL_UPDATED',
  'DUNNING_SENT',
  'DUNNING_STATUS_CHANGED',
  'INSTRUCTION_ASSIGNED',
  'INSTRUCTION_CONFIRMED',
  'INSTRUCTION_CREATED',
  'INSTRUCTION_PAPER_DELETED',
  'INSTRUCTION_PAPER_RECORDED',
  'INSTRUCTION_PAPER_UPDATED',
  'INSTRUCTION_RECORD_READ',
  'INSTRUCTION_REJECTED',
  'INSTRUCTION_SIGNED',
  'INSTRUCTION_UNASSIGNED',
  'INSTRUCTION_UPDATED',
  'LDAP_GROUP_CHANGE_FAILED',
  'LDAP_GROUP_MEMBER_ADDED',
  'LDAP_GROUP_MEMBER_REMOVED',
  'LDAP_USER_CREATED',
  'LDAP_USER_DELETED',
  'LDAP_USER_MEMBER_GROUP_REMOVED',
  'LDAP_USER_UPDATED',
  'MEMBERSHIP_APPLICATION_ACCEPTED',
  'MEMBERSHIP_APPLICATION_CONFIRMATION_RESENT',
  'MEMBERSHIP_APPLICATION_CONFIRMED',
  'MEMBERSHIP_APPLICATION_DELETED',
  'MEMBERSHIP_APPLICATION_REJECTED',
  'MEMBERSHIP_APPLICATION_SUBMITTED',
  'MEMBER_CREATED',
  'MEMBER_DELETED',
  'MEMBER_LDAP_LINKED',
  'MEMBER_LDAP_UNLINKED',
  'MEMBER_PUBLICATION_CONSENT_CHANGED',
  'MEMBER_SELF_UPDATED',
  'MEMBER_UPDATED',
  'MEMBERS_IMPORTED',
  'PASSWORD_CHANGED',
  'SLACK_REFRESHED',
  'SEPA_ITEM_RETURNED',
  'SEPA_PRENOTIFICATIONS_SENT',
  'SEPA_RETURN_UNDONE',
  'SEPA_RUN_CANCELLED',
  'SEPA_RUN_CREATED',
  'SEPA_RUN_EXPORTED',
  'SEPA_RUN_UPDATED',
] as const
export type AuditAction = (typeof AUDIT_ACTIONS)[number]

type AuditEntry = {
  action: AuditAction
  actorUid: string
  targetType?: string
  targetIds?: number[]
  details?: Record<string, unknown>
}

const pending = new Set<Promise<void>>()

/** Waits for the inserts still in flight (graceful shutdown, tests) */
export const flushAuditLog = async (): Promise<void> => {
  await Promise.allSettled([...pending])
}

/** Fire and forget: the audited action does not wait for, or fail with, the insert */
function persist(entry: AuditEntry): void {
  const write = Promise.resolve()
    .then(() =>
      db.insert(auditLog).values({
        action: entry.action,
        actorUid: entry.actorUid,
        targetType: entry.targetType ?? null,
        targetIds: entry.targetIds ?? null,
        details: entry.details ?? null,
        requestId: currentRequestId()?.slice(0, 64) ?? null,
      })
    )
    .then(
      () => undefined,
      (err: unknown) => {
        // The payload stays out of the message: it is the point of the log line
        logger.error('Audit log entry could not be stored', { action: entry.action, err: String(err) })
      }
    )
    .finally(() => pending.delete(write))
  pending.add(write)
}

/**
 * Account lifecycle: the LDAP account of a former member is deleted. Member id
 * only, no uid. Awaited and in the caller's transaction, unlike the other
 * entries: no deletion without its record (it also counts towards the limit).
 */
export async function storeAccountDeleted(
  exec: Pick<typeof db, 'insert'>,
  memberId: number,
  details: { groups: number },
  createdAt: Date
): Promise<void> {
  await exec.insert(auditLog).values({
    action: 'ACCOUNT_LIFECYCLE_DELETED',
    actorUid: 'system',
    targetType: 'member',
    targetIds: [memberId],
    details,
    createdAt,
    requestId: currentRequestId()?.slice(0, 64) ?? null,
  })
}

/** What was tried on /groups; group and uid as asked for, the reason a text of the server */
export type GroupAttempt = {
  change: 'read' | 'add' | 'remove'
  group?: string | undefined
  ldapUid?: string | undefined
  status: number
  reason: string
}

export const useAuditLog = (): {
  logMemberCreated: (memberId: number, membershipNumber: string, operatorUid?: string) => void
  logMemberUpdated: (memberId: number, membershipNumber: string, changedFields: string[], operatorUid?: string) => void
  logMemberDeleted: (memberId: number, membershipNumber: string, operatorUid?: string) => void
  logMemberSelfUpdated: (memberId: number, changedFields: string[], operatorUid: string) => void
  logMembersImported: (counts: { total: number; created: number; skippedDuplicates: number; errors: number }, memberIds: number[], operatorUid: string) => void
  logPublicationConsentChanged: (memberId: number, given: boolean, version: string, operatorUid: string) => void
  logMemberLdapLinked: (memberId: number, ldapUid: string, operatorUid?: string) => void
  logMemberLdapUnlinked: (memberId: number, ldapUid: string, operatorUid?: string) => void
  logLdapUserUpdated: (uid: string, changedFields: string[], operatorUid?: string) => void
  logLdapUserDeleted: (uid: string, operatorUid?: string) => void
  logLdapUserMemberGroupRemoved: (uid: string, operatorUid?: string) => void
  logLdapGroupMember: (change: 'added' | 'removed', group: string, uid: string, operatorUid: string) => void
  logLdapGroupRefused: (operatorUid: string, attempt: GroupAttempt) => void
  logAccountLifecycle: (kind: 'locked' | 'unlocked', uid: string, details: { group: boolean; authentik: boolean }, operatorUid?: string) => void
  logLdapUserCreated: (uid: string, operatorUid?: string) => void
  logSlackRefreshed: (operatorUid?: string) => void
  logAuthenticationAttempt: (username: string, success: boolean, reason?: string, ip?: string) => void
  logPasswordChanged: (username: string, operatorUid?: string) => void
  logAccessDenied: (username: string, resource: string, reason: string, ip?: string) => void
  logDunningSent: (caseId: number, memberId: number, stage: number, operatorUid?: string) => void
  logDunningManual: (
    action: Extract<AuditAction, `DUNNING_MANUAL_${string}`>,
    caseId: number,
    details: { memberId: number; stage: number; channel: string | null; warnings?: string[] },
    operatorUid?: string
  ) => void
  logDunningStatusChanged: (caseId: number, status: string, operatorUid?: string, reason?: string) => void
  logMembershipApplicationSubmitted: (applicationId: number, anonymizedIp: string) => void
  logMembershipApplicationConfirmed: (applicationId: number) => void
  logMembershipApplicationAccepted: (applicationId: number, memberId: number, operatorUid?: string) => void
  logMembershipApplicationRejected: (applicationId: number, operatorUid?: string) => void
  logMembershipApplicationConfirmationResent: (applicationId: number, operatorUid?: string) => void
  logMembershipApplicationDeleted: (applicationId: number, operatorUid?: string) => void
  logSepaRun: (
    action: Extract<AuditAction, `SEPA_${string}`>,
    runId: number,
    details: Record<string, unknown>,
    operatorUid?: string
  ) => void
  logApplicationBankDetailsRead: (applicationId: number, operatorUid?: string) => void
  logInstruction: (
    action: Extract<AuditAction, `INSTRUCTION_${string}`>,
    instructionId: number,
    details: { memberId?: number; version?: number; changed?: string[]; recordId?: number },
    operatorUid: string
  ) => void
} => {
  /** Instruction events: ids, version and field names only; never names, notes or signatures */
  const logInstruction = (
    action: Extract<AuditAction, `INSTRUCTION_${string}`>,
    instructionId: number,
    details: { memberId?: number; version?: number; changed?: string[]; recordId?: number },
    operatorUid: string
  ): void => {
    logger.info('AUDIT: Instruction event', { action, instructionId, ...details, operator: operatorUid })
    persist({ action, actorUid: operatorUid, targetType: 'instruction', targetIds: [instructionId], details })
  }

  /**
   * Log successful member creation
   */
  const logMemberCreated = (
    memberId: number,
    membershipNumber: string,
    operatorUid?: string
  ): void => {
    logger.info('AUDIT: Member created', {
      action: 'MEMBER_CREATED',
      memberId,
      membershipNumber,
      operator: operatorUid || 'system',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'MEMBER_CREATED', actorUid: operatorUid || 'system', targetType: 'member', targetIds: [memberId] })
  }

  /**
   * Log member update
   */
  const logMemberUpdated = (
    memberId: number,
    membershipNumber: string,
    changedFields: string[],
    operatorUid?: string
  ): void => {
    logger.info('AUDIT: Member updated', {
      action: 'MEMBER_UPDATED',
      memberId,
      membershipNumber,
      changedFields,
      operator: operatorUid || 'system',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'MEMBER_UPDATED', actorUid: operatorUid || 'system', targetType: 'member', targetIds: [memberId], details: { changedFields } })
  }

  /** CSV import: counts and the new ids only, never a value from the file */
  const logMembersImported = (
    counts: { total: number; created: number; skippedDuplicates: number; errors: number },
    memberIds: number[],
    operatorUid: string
  ): void => {
    logger.info('AUDIT: Members imported from CSV', { action: 'MEMBERS_IMPORTED', ...counts, operator: operatorUid })
    persist({ action: 'MEMBERS_IMPORTED', actorUid: operatorUid, targetType: 'member', targetIds: memberIds, details: counts })
  }

  /** A member changed their own record: field names only, never the values */
  const logMemberSelfUpdated = (memberId: number, changedFields: string[], operatorUid: string): void => {
    logger.info('AUDIT: Member changed own record', { action: 'MEMBER_SELF_UPDATED', memberId, changedFields, operator: operatorUid })
    persist({ action: 'MEMBER_SELF_UPDATED', actorUid: operatorUid, targetType: 'member', targetIds: [memberId], details: { changedFields } })
  }

  /** Photo/video/social media consent given or withdrawn, with the legal-text version shown */
  const logPublicationConsentChanged = (memberId: number, given: boolean, version: string, operatorUid: string): void => {
    logger.info('AUDIT: Publication consent changed', { action: 'MEMBER_PUBLICATION_CONSENT_CHANGED', memberId, given, version, operator: operatorUid })
    persist({ action: 'MEMBER_PUBLICATION_CONSENT_CHANGED', actorUid: operatorUid, targetType: 'member', targetIds: [memberId], details: { given, version } })
  }

  /**
   * Log member deletion
   */
  const logMemberDeleted = (
    memberId: number,
    membershipNumber: string,
    operatorUid?: string
  ): void => {
    logger.warn('AUDIT: Member deleted', {
      action: 'MEMBER_DELETED',
      memberId,
      membershipNumber,
      operator: operatorUid || 'system',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'MEMBER_DELETED', actorUid: operatorUid || 'system', targetType: 'member', targetIds: [memberId] })
  }

  /**
   * Log member LDAP linking
   */
  const logMemberLdapLinked = (
    memberId: number,
    ldapUid: string,
    operatorUid?: string
  ): void => {
    logger.info('AUDIT: Member linked to LDAP', {
      action: 'MEMBER_LDAP_LINKED',
      memberId,
      ldapUid,
      operator: operatorUid || 'system',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'MEMBER_LDAP_LINKED', actorUid: operatorUid || 'system', targetType: 'member', targetIds: [memberId], details: { ldapUid } })
  }

  /**
   * Log member LDAP unlinking
   */
  const logMemberLdapUnlinked = (
    memberId: number,
    ldapUid: string,
    operatorUid?: string
  ): void => {
    logger.warn('AUDIT: Member unlinked from LDAP', {
      action: 'MEMBER_LDAP_UNLINKED',
      memberId,
      ldapUid,
      operator: operatorUid || 'system',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'MEMBER_LDAP_UNLINKED', actorUid: operatorUid || 'system', targetType: 'member', targetIds: [memberId], details: { ldapUid } })
  }

  /**
   * Log LDAP user creation
   */
  const logLdapUserCreated = (
    uid: string,
    operatorUid?: string
  ): void => {
    logger.info('AUDIT: LDAP user created', {
      action: 'LDAP_USER_CREATED',
      ldapUid: uid,
      operator: operatorUid || 'system',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'LDAP_USER_CREATED', actorUid: operatorUid || 'system', targetType: 'ldap_user', details: { ldapUid: uid } })
  }

  /**
   * Log LDAP user update
   */
  const logLdapUserUpdated = (
    uid: string,
    changedAttributes: string[],
    operatorUid?: string
  ): void => {
    logger.info('AUDIT: LDAP user updated', {
      action: 'LDAP_USER_UPDATED',
      ldapUid: uid,
      changedAttributes,
      operator: operatorUid || 'system',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'LDAP_USER_UPDATED', actorUid: operatorUid || 'system', targetType: 'ldap_user', details: { ldapUid: uid, changedAttributes } })
  }

  /**
   * Log LDAP user deletion
   */
  const logLdapUserDeleted = (
    uid: string,
    operatorUid?: string
  ): void => {
    logger.warn('AUDIT: LDAP user deleted', {
      action: 'LDAP_USER_DELETED',
      ldapUid: uid,
      operator: operatorUid || 'system',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'LDAP_USER_DELETED', actorUid: operatorUid || 'system', targetType: 'ldap_user', details: { ldapUid: uid } })
  }

  /**
   * Log removal of an LDAP user from the member group
   */
  /** Account lifecycle: a left member's account was locked (group removal, authentik off) or unlocked again */
  const logAccountLifecycle = (
    kind: 'locked' | 'unlocked',
    uid: string,
    details: { group: boolean; authentik: boolean },
    operatorUid?: string
  ): void => {
    const action = kind === 'locked' ? 'ACCOUNT_LIFECYCLE_LOCKED' : 'ACCOUNT_LIFECYCLE_UNLOCKED'
    logger.warn(`AUDIT: account lifecycle ${kind}`, { action, operator: operatorUid || 'system', timestamp: new Date().toISOString() })
    persist({ action, actorUid: operatorUid || 'system', targetType: 'ldap_user', details: { ldapUid: uid, ...details } })
  }

  const logLdapUserMemberGroupRemoved = (
    uid: string,
    operatorUid?: string
  ): void => {
    logger.warn('AUDIT: LDAP user removed from member group', {
      action: 'LDAP_USER_MEMBER_GROUP_REMOVED',
      ldapUid: uid,
      operator: operatorUid || 'system',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'LDAP_USER_MEMBER_GROUP_REMOVED', actorUid: operatorUid || 'system', targetType: 'ldap_user', details: { ldapUid: uid } })
  }

  /** A person added to or removed from a managed group (services/groupManagement.ts) */
  const logLdapGroupMember = (change: 'added' | 'removed', group: string, uid: string, operatorUid: string): void => {
    const action = change === 'added' ? 'LDAP_GROUP_MEMBER_ADDED' : 'LDAP_GROUP_MEMBER_REMOVED'
    logger.warn(`AUDIT: LDAP group member ${change}`, {
      action,
      group,
      ldapUid: uid,
      operator: operatorUid,
      timestamp: new Date().toISOString(),
    })
    persist({ action, actorUid: operatorUid, targetType: 'ldap_group', details: { group, ldapUid: uid } })
  }

  /** A request on /groups that was refused (403: ACCESS_DENIED) or a change that did not happen */
  const logLdapGroupRefused = (operatorUid: string, attempt: GroupAttempt): void => {
    const action = attempt.status === 403 ? 'ACCESS_DENIED' : 'LDAP_GROUP_CHANGE_FAILED'
    logger.warn('AUDIT: LDAP group request refused', { action, ...attempt, operator: operatorUid, timestamp: new Date().toISOString() })
    persist({ action, actorUid: operatorUid, targetType: 'ldap_group', details: attempt })
  }

  /** Log a manual fetch of the Slack member list (operator only, no Slack data) */
  const logSlackRefreshed = (operatorUid?: string): void => {
    logger.info('AUDIT: Slack member list refreshed', {
      action: 'SLACK_REFRESHED',
      operator: operatorUid || 'system',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'SLACK_REFRESHED', actorUid: operatorUid || 'system' })
  }

  /**
   * Log authentication attempt
   */
  const logAuthenticationAttempt = (
    username: string,
    success: boolean,
    reason?: string,
    ip?: string
  ): void => {
    if (success) {
      logger.info('AUDIT: Authentication successful', {
        action: 'AUTH_SUCCESS',
        username,
        ip: ip || 'unknown',
        timestamp: new Date().toISOString(),
      })
      // Successful logins stay in the container log only (no 24-month login history)
    } else {
      logger.warn('AUDIT: Authentication failed', {
        action: 'AUTH_FAILED',
        username,
        reason: reason || 'Unknown',
        ip: ip || 'unknown',
        timestamp: new Date().toISOString(),
      })
      // The typed username may be anything (a mistyped password), the IP is personal: neither is stored
      persist({ action: 'AUTH_FAILED', actorUid: 'anonymous', details: { reason: reason || 'Unknown' } })
    }
  }

  /**
   * Log password change
   */
  const logPasswordChanged = (
    username: string,
    operatorUid?: string
  ): void => {
    logger.info('AUDIT: Password changed', {
      action: 'PASSWORD_CHANGED',
      username,
      operator: operatorUid || username,
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'PASSWORD_CHANGED', actorUid: operatorUid || username, targetType: 'ldap_user', details: { ldapUid: username } })
  }

  /**
   * Log access denied
   */
  const logAccessDenied = (
    username: string,
    resource: string,
    reason: string,
    ip?: string
  ): void => {
    logger.warn('AUDIT: Access denied', {
      action: 'ACCESS_DENIED',
      username,
      resource,
      reason,
      ip: ip || 'unknown',
      timestamp: new Date().toISOString(),
    })
    // Resource is a route path, reason a fixed text of the access check
    persist({ action: 'ACCESS_DENIED', actorUid: username, details: { resource, reason } })
  }

  /**
   * Log a membership application coming in from the public form. No personal
   * data: the application itself is in the database, this is only the trail.
   */
  const logMembershipApplicationSubmitted = (applicationId: number, anonymizedIp: string): void => {
    logger.info('AUDIT: Membership application submitted', {
      action: 'MEMBERSHIP_APPLICATION_SUBMITTED',
      applicationId,
      anonymizedIp,
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'MEMBERSHIP_APPLICATION_SUBMITTED', actorUid: 'applicant', targetType: 'application', targetIds: [applicationId] })
  }

  /**
   * Log the confirmed email address of an application (double opt-in)
   */
  const logMembershipApplicationConfirmed = (applicationId: number): void => {
    logger.info('AUDIT: Membership application confirmed', {
      action: 'MEMBERSHIP_APPLICATION_CONFIRMED',
      applicationId,
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'MEMBERSHIP_APPLICATION_CONFIRMED', actorUid: 'applicant', targetType: 'application', targetIds: [applicationId] })
  }

  /**
   * Log the decisions on an application - who turned it into a member,
   * rejected it or removed it
   */
  const logMembershipApplicationAccepted = (applicationId: number, memberId: number, operatorUid?: string): void => {
    logger.info('AUDIT: Membership application accepted', {
      action: 'MEMBERSHIP_APPLICATION_ACCEPTED',
      applicationId,
      memberId,
      operatorUid: operatorUid || 'unknown',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'MEMBERSHIP_APPLICATION_ACCEPTED', actorUid: operatorUid || 'unknown', targetType: 'application', targetIds: [applicationId], details: { memberId } })
  }

  /** Run state changes; details are ids, counts, the date and amounts - never IBANs or names */
  const logSepaRun = (
    action: Extract<AuditAction, `SEPA_${string}`>,
    runId: number,
    details: Record<string, unknown>,
    operatorUid?: string
  ): void => {
    logger.info('AUDIT: SEPA run', { action, runId, ...details, operatorUid: operatorUid || 'unknown', timestamp: new Date().toISOString() })
    persist({ action, actorUid: operatorUid || 'unknown', targetType: 'sepa_run', targetIds: [runId], details })
  }

  const logDunningSent = (caseId: number, memberId: number, stage: number, operatorUid?: string): void => {
    logger.info('AUDIT: Dunning notice sent', {
      action: 'DUNNING_SENT',
      caseId,
      memberId,
      stage,
      operatorUid: operatorUid || 'unknown',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'DUNNING_SENT', actorUid: operatorUid || 'unknown', targetType: 'dunning_case', targetIds: [caseId], details: { memberId, stage } })
  }

  const logDunningManual = (
    action: Extract<AuditAction, `DUNNING_MANUAL_${string}`>,
    caseId: number,
    details: { memberId: number; stage: number; channel: string | null; warnings?: string[] },
    operatorUid?: string
  ): void => {
    logger.info('AUDIT: Dunning notice recorded manually', {
      action,
      caseId,
      ...details,
      operatorUid: operatorUid || 'unknown',
      timestamp: new Date().toISOString(),
    })
    persist({ action, actorUid: operatorUid || 'unknown', targetType: 'dunning_case', targetIds: [caseId], details })
  }

  const logDunningStatusChanged = (caseId: number, status: string, operatorUid?: string, reason?: string): void => {
    logger.info('AUDIT: Dunning status changed', {
      action: 'DUNNING_STATUS_CHANGED',
      caseId,
      status,
      ...(reason ? { reason } : {}),
      operatorUid: operatorUid || 'unknown',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'DUNNING_STATUS_CHANGED', actorUid: operatorUid || 'unknown', targetType: 'dunning_case', targetIds: [caseId], details: { status, hasReason: Boolean(reason) } })
  }

  const logMembershipApplicationRejected = (applicationId: number, operatorUid?: string): void => {
    logger.info('AUDIT: Membership application rejected', {
      action: 'MEMBERSHIP_APPLICATION_REJECTED',
      applicationId,
      operatorUid: operatorUid || 'unknown',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'MEMBERSHIP_APPLICATION_REJECTED', actorUid: operatorUid || 'unknown', targetType: 'application', targetIds: [applicationId] })
  }

  const logMembershipApplicationConfirmationResent = (applicationId: number, operatorUid?: string): void => {
    logger.info('AUDIT: Membership application confirmation mail resent', {
      action: 'MEMBERSHIP_APPLICATION_CONFIRMATION_RESENT',
      applicationId,
      operatorUid: operatorUid || 'unknown',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'MEMBERSHIP_APPLICATION_CONFIRMATION_RESENT', actorUid: operatorUid || 'unknown', targetType: 'application', targetIds: [applicationId] })
  }

  const logMembershipApplicationDeleted = (applicationId: number, operatorUid?: string): void => {
    logger.info('AUDIT: Membership application deleted', {
      action: 'MEMBERSHIP_APPLICATION_DELETED',
      applicationId,
      operatorUid: operatorUid || 'unknown',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'MEMBERSHIP_APPLICATION_DELETED', actorUid: operatorUid || 'unknown', targetType: 'application', targetIds: [applicationId] })
  }

  /** The readable IBAN, BIC and signature of an application were opened */
  const logApplicationBankDetailsRead = (applicationId: number, operatorUid?: string): void => {
    logger.info('AUDIT: Application bank details read', {
      action: 'APPLICATION_BANK_DETAILS_READ',
      applicationId,
      operatorUid: operatorUid || 'unknown',
      timestamp: new Date().toISOString(),
    })
    persist({ action: 'APPLICATION_BANK_DETAILS_READ', actorUid: operatorUid || 'unknown', targetType: 'application', targetIds: [applicationId] })
  }

  return {
    logApplicationBankDetailsRead,
    logMembershipApplicationSubmitted,
    logMembershipApplicationConfirmed,
    logMembershipApplicationAccepted,
    logMembershipApplicationRejected,
    logMembershipApplicationConfirmationResent,
    logMembershipApplicationDeleted,
    logMemberCreated,
    logMemberUpdated,
    logMemberDeleted,
    logInstruction,
    logMemberSelfUpdated,
    logMembersImported,
    logPublicationConsentChanged,
    logMemberLdapLinked,
    logMemberLdapUnlinked,
    logLdapUserCreated,
    logLdapUserUpdated,
    logLdapUserDeleted,
    logLdapUserMemberGroupRemoved,
    logLdapGroupMember,
    logLdapGroupRefused,
    logAccountLifecycle,
    logSlackRefreshed,
    logAuthenticationAttempt,
    logPasswordChanged,
    logAccessDenied,
    logDunningSent,
    logDunningManual,
    logDunningStatusChanged,
    logSepaRun,
  }
}

/** Retention: deletes entries older than `months` months, returns how many */
export async function deleteAuditLogOlderThan(months: number): Promise<number> {
  const cutoff = new Date()
  cutoff.setMonth(cutoff.getMonth() - months)
  const deleted = await db.delete(auditLog).where(lt(auditLog.createdAt, cutoff)).returning({ id: auditLog.id })
  if (deleted.length > 0) logger.info('Audit log entries deleted by retention', { months, count: deleted.length })
  return deleted.length
}

export type AuditLogQuery = { action?: string; from?: Date; to?: Date; limit: number; offset: number }

/** Newest first; `total` counts all rows matching the filter */
export async function listAuditLog(q: AuditLogQuery): Promise<{ total: number; items: (typeof auditLog.$inferSelect)[] }> {
  const where = and(
    q.action ? eq(auditLog.action, q.action) : undefined,
    q.from ? gte(auditLog.createdAt, q.from) : undefined,
    q.to ? lt(auditLog.createdAt, q.to) : undefined
  )
  const items = await db
    .select()
    .from(auditLog)
    .where(where)
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(q.limit)
    .offset(q.offset)
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLog).where(where)
  return { total: count?.n ?? 0, items }
}
