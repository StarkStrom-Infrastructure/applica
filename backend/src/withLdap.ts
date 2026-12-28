// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Client } from 'ldapts'

export type LdapConnector = {
  getLdapClient: () => Promise<Client>
  safeUnbind: (client: Client) => Promise<void>
}

/**
 * Run `fn` with a bound admin client and always release it afterwards.
 * An unbind failure is logged by safeUnbind and never replaces the result
 * or the error of `fn`; a failing bind propagates (sanitized by getLdapClient).
 * `connector` exists for tests; ./ldap is imported lazily so module mocks of
 * other test files still apply.
 */
export async function withLdap<T>(fn: (client: Client) => Promise<T>, connector?: LdapConnector): Promise<T> {
  const { getLdapClient, safeUnbind } = connector ?? (await import('./ldap'))
  const client = await getLdapClient()
  try {
    return await fn(client)
  } finally {
    await safeUnbind(client)
  }
}
