import { Client } from 'ldapts'
import { getEnv } from './common/util'
import { logger } from './common/logger'

export const ldapConfig = {
  url: getEnv('LDAP_URL'),
  baseDn: getEnv('LDAP_BASE_DN'),
  adminDn: process.env['LDAP_ADMIN_DN'] || `cn=admin,${getEnv('LDAP_BASE_DN')}`,
  adminPassword: getEnv('LDAP_ADMIN_PASSWORD'),
  fieldLeaderDn: getEnv('LDAP_LEADER_DN'),
  // Optional: without it nobody can use the dunning feature
  boardDn: process.env['LDAP_BOARD_DN'] || '',
  // Optional: group of the club's members (member self-service, MEMBER_SELF_SERVICE=true)
  memberDn: process.env['LDAP_MEMBER_GROUP_DN'] || '',
  // Configurable people OU (defaults to 'ou=people')
  peopleOu: process.env['LDAP_PEOPLE_OU'] || 'ou=people',
  // Default groups to add new users to (semicolon-separated DNs)
  defaultGroups: (process.env['LDAP_DEFAULT_GROUPS'] || '')
    .split(';')
    .map(g => g.trim())
    .filter(g => g.length > 0),
  // timeout for LDAP ops in ms
  opTimeout: Number(process.env['LDAP_OP_TIMEOUT']) || 5_000,
  // Upgrade a plaintext ldap:// connection to TLS via the StartTLS extended
  // operation, for servers that use STARTTLS instead of implicit TLS (ldaps://)
  startTls: process.env['LDAP_START_TLS'] === 'true',
}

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
