// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { type Client } from 'ldapts'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { createLdapClient, safeUnbind } from '../ldap'
import { logger } from '../common/logger'
import { authentikConfig } from './authentikRecovery'
import { setAuthentikPassword } from './authentikUsers'
import { setUserPassword } from './ldapUserService'

/**
 * Operator-set password of an existing LDAP user.
 *
 * With authentik configured the password goes through authentik: it is the
 * password source of the users (LDAP source with sync_users_password) and may
 * hold its own hash from a recovery flow, which a plain LDAP write would
 * leave valid. authentik writes the new password back to LDAP; an LDAP bind
 * as the user then proves the writeback happened. A user authentik does not
 * know yet, or no authentik at all: the password is set directly via the Password Modify
 * extended operation (the server hashes it).
 *
 * The caller has already checked the target (assertLdapTargetAllowed). The
 * password is never logged or returned.
 */

export type PasswordSetVia = 'authentik' | 'ldap'

const VERIFY_ATTEMPTS = 3
const VERIFY_DELAY_MS = 500

/** True when binding as `dn` with `password` works */
async function bindWorks(dn: string, password: string): Promise<boolean> {
  let client: Client | undefined
  try {
    client = await createLdapClient()
    await client.bind(dn, password)
    return true
  } catch {
    return false
  } finally {
    await safeUnbind(client)
  }
}

async function writeLdapPassword(client: Client, dn: string, password: string): Promise<void> {
  await setUserPassword(client, dn, password)
}

export async function setLdapUserPassword(
  client: Client,
  user: { uid: string; dn: string },
  password: string,
  opts: { delayMs?: number; fetchFn?: typeof fetch } = {}
): Promise<PasswordSetVia> {
  const cfg = authentikConfig()
  if (cfg) {
    let result
    try {
      result = await setAuthentikPassword(cfg, user.uid, password, opts.fetchFn)
    } catch (err) {
      if (err instanceof HTTPException) throw err
      logger.warn('authentik refused to set the password', { uid: user.uid, reason: err instanceof Error ? err.message : 'unexpected error' })
      throw new HTTPException(StatusCodes.BAD_GATEWAY, { message: 'authentik did not accept the password change' })
    }
    if (result === 'set') {
      for (let i = 0; i < VERIFY_ATTEMPTS; i++) {
        if (i > 0) await new Promise((r) => setTimeout(r, opts.delayMs ?? VERIFY_DELAY_MS))
        if (await bindWorks(user.dn, password)) return 'authentik'
      }
      logger.error('password set in authentik, but the LDAP writeback did not happen', { uid: user.uid })
      throw new HTTPException(StatusCodes.BAD_GATEWAY, {
        message: 'Password set in authentik, but the LDAP writeback did not happen',
      })
    }
    logger.info('user not in authentik yet, setting the password in LDAP only', { uid: user.uid })
  }

  await writeLdapPassword(client, user.dn, password)
  return 'ldap'
}
