import type { LdapUser } from '../models/ldapUser'
import { logger } from '../common/logger'

let warnedInactive = false

/**
 * A mailbox account logs in at the mail server with its LDAP `mail`
 * (mailEnabled=TRUE, or an address in the club's own domain), so that value
 * is not a contact address the member form may overwrite
 */
export function isMailboxAccount(user: Pick<LdapUser, 'mail' | 'mailEnabled'>, mailDomain?: string): boolean {
  if (user.mailEnabled === true) return true
  if (user.mailEnabled === undefined && !mailDomain && !warnedInactive) {
    warnedInactive = true
    logger.warn('Mailbox protection inactive: no mailEnabled in LDAP and ORG_MAIL_DOMAIN not set')
  }
  const mail = user.mail?.trim()
  if (!mailDomain || !mail) return false
  return mail.toLowerCase().endsWith(`@${mailDomain.toLowerCase()}`)
}
