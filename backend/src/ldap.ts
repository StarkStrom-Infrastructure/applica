// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
import { Client } from 'ldapts'
import { getConfig } from './config'
import { logger } from './common/logger'
import { guardLdapClient } from './services/protectedAccounts'

// Optional: boardDn (without it nobody can use dunning), memberDn (member
// self-service), startTls (STARTTLS upgrade of a plaintext ldap:// connection)
type LdapConfig = ReturnType<typeof getConfig>['ldap']
// Read through to getConfig() so resetConfig() after a test's env setup applies
export const ldapConfig: LdapConfig = new Proxy({} as LdapConfig, {
  get: (_t, prop) => Reflect.get(getConfig().ldap, prop),
  ownKeys: () => Reflect.ownKeys(getConfig().ldap),
  getOwnPropertyDescriptor: (_t, prop) => {
    const d = Reflect.getOwnPropertyDescriptor(getConfig().ldap, prop)
    return d && { ...d, configurable: true }
  },
})

async function bindWithTimeout(client: Client, dn: string, password: string, timeoutMs: number): Promise<void> {
  return Promise.race([
    client.bind(dn, password),
    new Promise<void>((_, rej) => setTimeout(() => rej(new Error('LDAP bind timeout')), timeoutMs)),
  ])
}

/**
 * Create an LDAP client, upgrading to TLS via StartTLS first when configured
 * (LDAP_START_TLS=true). Used for both the shared admin client and the
 * per-login user-bind client so encryption is applied consistently.
 */
async function realCreateLdapClient(): Promise<Client> {
  const client = new Client({
    url: ldapConfig.url,
    // best-effort socket/connect timeouts (may be ignored depending on environment)
    timeout: ldapConfig.opTimeout,
    connectTimeout: ldapConfig.opTimeout,
  } as any) as Client

  if (ldapConfig.startTls) {
    await client.startTLS()
  }

  return client
}

async function realGetLdapClient(): Promise<Client> {
  const client = await impl.createLdapClient()

  try {
    await bindWithTimeout(client, ldapConfig.adminDn, ldapConfig.adminPassword, ldapConfig.opTimeout)
  } catch (err) {
    try {
      await client.unbind()
    } catch {
      // ignore unbind errors during failure path
    }

    // rethrow a sanitized error
    const e = err instanceof Error ? err : new Error(String(err))
    e.message = 'LDAP unavailable'
    throw e
  }

  return client
}

async function realSafeUnbind(client?: Client): Promise<void> {
  if (!client) return
  try {
    await client.unbind()
  } catch (err) {
    // log and ignore - unbind failures should not crash the request
    // prefer structured logging
    logger.warn('LDAP unbind failed', { err: String(err) })
  }
}

type LdapImpl = {
  createLdapClient: () => Promise<Client>
  getLdapClient: () => Promise<Client>
  safeUnbind: (client?: Client) => Promise<void>
}
const real: LdapImpl = { createLdapClient: realCreateLdapClient, getLdapClient: realGetLdapClient, safeUnbind: realSafeUnbind }
let impl: LdapImpl = real

export const createLdapClient = (): Promise<Client> => impl.createLdapClient()
// Every writing client goes through the admin account guard (services/protectedAccounts.ts)
export const getLdapClient = async (): Promise<Client> => guardLdapClient(await impl.getLdapClient())
export const safeUnbind = (client?: Client): Promise<void> => impl.safeUnbind(client)

/** Tests only: replace parts of the connection layer until the returned function is called */
export function overrideLdap(parts: Partial<LdapImpl>): () => void {
  const previous = impl
  impl = { ...previous, ...parts }
  return () => {
    impl = previous
  }
}
