import { Client } from 'ldapts'
import { getConfig } from './config'
import { logger } from './common/logger'

// Optional: boardDn (without it nobody can use dunning), memberDn (member
// self-service), startTls (STARTTLS upgrade of a plaintext ldap:// connection)
export const ldapConfig = { ...getConfig().ldap }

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
export async function createLdapClient(): Promise<Client> {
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

export async function getLdapClient(): Promise<Client> {
  const client = await createLdapClient()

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

export async function safeUnbind(client?: Client): Promise<void> {
  if (!client) return
  try {
    await client.unbind()
  } catch (err) {
    // log and ignore - unbind failures should not crash the request
    // prefer structured logging
    logger.warn('LDAP unbind failed', { err: String(err) })
  }
}
