import type { LdapUser } from '../models/ldapUser'

/**
 * A mailbox account logs in at the mail server with its LDAP `mail`
 * (mailEnabled=TRUE, or an address in the club's own domain), so that value
 * is not a contact address the member form may overwrite
 */
export function isMailboxAccount(user: Pick<LdapUser, 'mail' | 'mailEnabled'>, mailDomain?: string): boolean {
  if (user.mailEnabled === true) return true
  if (!mailDomain || !user.mail) return false
  return user.mail.toLowerCase().endsWith(`@${mailDomain.toLowerCase()}`)
}
