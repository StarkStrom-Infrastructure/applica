/**
 * Composable for audit logging of sensitive operations
 * Logs all administrative and sensitive user actions for compliance and security monitoring
 * 
 * Usage:
 * const auditLog = useAuditLog()
 * auditLog.logMemberCreated(memberId, operatorUid, memberData)
 * auditLog.logMemberDeleted(memberId, operatorUid)
 * auditLog.logAuthenticationAttempt(username, success)
 */

import { logger } from '../common/logger'

export const useAuditLog = (): {
  logMemberCreated: (memberId: number, membershipNumber: string, operatorUid?: string) => void
  logMemberUpdated: (memberId: number, membershipNumber: string, changedFields: string[], operatorUid?: string) => void
  logMemberDeleted: (memberId: number, membershipNumber: string, operatorUid?: string) => void
  logMemberLdapLinked: (memberId: number, ldapUid: string, operatorUid?: string) => void
  logMemberLdapUnlinked: (memberId: number, ldapUid: string, operatorUid?: string) => void
  logLdapUserUpdated: (uid: string, changedFields: string[], operatorUid?: string) => void
  logLdapUserDeleted: (uid: string, operatorUid?: string) => void
  logLdapUserCreated: (uid: string, operatorUid?: string) => void
  logAuthenticationAttempt: (username: string, success: boolean, reason?: string, ip?: string) => void
  logPasswordChanged: (username: string, operatorUid?: string) => void
  logAccessDenied: (username: string, resource: string, reason: string, ip?: string) => void
  logDunningSent: (caseId: number, memberId: number, stage: number, operatorUid?: string) => void
  logDunningStatusChanged: (caseId: number, status: string, operatorUid?: string, reason?: string) => void
  logMembershipApplicationSubmitted: (applicationId: number, anonymizedIp: string) => void
  logMembershipApplicationConfirmed: (applicationId: number) => void
  logMembershipApplicationAccepted: (applicationId: number, memberId: number, operatorUid?: string) => void
  logMembershipApplicationRejected: (applicationId: number, operatorUid?: string) => void
  logMembershipApplicationConfirmationResent: (applicationId: number, operatorUid?: string) => void
  logMembershipApplicationDeleted: (applicationId: number, operatorUid?: string) => void
  logBankDetailsExported: (memberIds: number[], operatorUid?: string) => void
  logApplicationBankDetailsRead: (applicationId: number, operatorUid?: string) => void
} => {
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
    } else {
      logger.warn('AUDIT: Authentication failed', {
        action: 'AUTH_FAILED',
        username,
        reason: reason || 'Unknown',
        ip: ip || 'unknown',
        timestamp: new Date().toISOString(),
      })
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
  }

  const logMembershipApplicationRejected = (applicationId: number, operatorUid?: string): void => {
    logger.info('AUDIT: Membership application rejected', {
      action: 'MEMBERSHIP_APPLICATION_REJECTED',
      applicationId,
      operatorUid: operatorUid || 'unknown',
      timestamp: new Date().toISOString(),
    })
  }

  const logMembershipApplicationConfirmationResent = (applicationId: number, operatorUid?: string): void => {
    logger.info('AUDIT: Membership application confirmation mail resent', {
      action: 'MEMBERSHIP_APPLICATION_CONFIRMATION_RESENT',
      applicationId,
      operatorUid: operatorUid || 'unknown',
      timestamp: new Date().toISOString(),
    })
  }

  const logMembershipApplicationDeleted = (applicationId: number, operatorUid?: string): void => {
    logger.info('AUDIT: Membership application deleted', {
      action: 'MEMBERSHIP_APPLICATION_DELETED',
      applicationId,
      operatorUid: operatorUid || 'unknown',
      timestamp: new Date().toISOString(),
    })
  }

  /**
   * Log every read of the decrypted bank details - they only leave the
   * system deliberately (SEPA export, CSV export with bank details)
   */
  const logBankDetailsExported = (memberIds: number[], operatorUid?: string): void => {
    logger.info('AUDIT: Bank details exported', {
      action: 'BANK_DETAILS_EXPORTED',
      memberCount: memberIds.length,
      memberIds,
      operatorUid: operatorUid || 'unknown',
      timestamp: new Date().toISOString(),
    })
  }

  /** The readable IBAN, BIC and signature of an application were opened */
  const logApplicationBankDetailsRead = (applicationId: number, operatorUid?: string): void => {
    logger.info('AUDIT: Application bank details read', {
      action: 'APPLICATION_BANK_DETAILS_READ',
      applicationId,
      operatorUid: operatorUid || 'unknown',
      timestamp: new Date().toISOString(),
    })
  }

  return {
    logBankDetailsExported,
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
    logMemberLdapLinked,
    logMemberLdapUnlinked,
    logLdapUserCreated,
    logLdapUserUpdated,
    logLdapUserDeleted,
    logAuthenticationAttempt,
    logPasswordChanged,
    logAccessDenied,
    logDunningSent,
    logDunningStatusChanged,
  }
}
