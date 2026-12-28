// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Client } from 'ldapts'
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

/**
 * Whether the entry holds a mailbox, by its mail flag or any address (also an
 * alias) in the club's domain. Such accounts are never deleted automatically
 */
export async function entryHoldsMailbox(client: Client, dn: string, mailDomain?: string): Promise<boolean> {
  const { searchEntries } = await client.search(dn, { scope: 'base', filter: '(objectClass=*)', attributes: ['mail', 'mailAlias', 'mailEnabled'] })
  const entry = searchEntries[0]
  const mailEnabled = [entry?.['mailEnabled']].flat().some((v) => String(v).toLowerCase() === 'true')
  const addresses = [entry?.['mail'], entry?.['mailAlias']].flat().map((v) => String(v ?? ''))
  return mailEnabled || addresses.some((mail) => isMailboxAccount({ mail }, mailDomain))
}
