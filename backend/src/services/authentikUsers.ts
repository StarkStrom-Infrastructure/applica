// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { HTTPException } from 'hono/http-exception'
import { logger } from '../common/logger'
import { authentikConfig, AuthentikError, type AuthentikConfig } from './authentikRecovery'
import { getConfig } from '../config'
import { ProtectedAccountError, writeAuthentikUser, type AuthentikUser } from './protectedAccounts'

/**
 * Removes the authentik user of a deleted member (opt-in: AUTHENTIK_DELETE_USERS=true,
 * plus AUTHENTIK_URL and AUTHENTIK_TOKEN). The LDAP account is deleted with the
 * member; without this the user would stay in authentik with its mail address.
 *
 * Needs the permission "Can delete User" (authentik_core.delete_user) on the
 * token - the welcome-mail worker only needs view_user. Best effort by design:
 * the member is deleted either way, a failure is only logged.
 */

const REQUEST_TIMEOUT_MS = 10_000

type Fetch = typeof fetch

export type AuthentikDeleteResult = 'disabled' | 'deleted' | 'not_found' | 'forbidden' | 'error'

export const authentikDeleteEnabled = (): boolean =>
  getConfig().authentik.deleteUsers

export async function deleteAuthentikUser(username: string, fetchFn: Fetch = fetch): Promise<AuthentikDeleteResult> {
  const cfg = authentikConfig()
  if (!authentikDeleteEnabled() || !cfg) return 'disabled'

  const init = (method: string): RequestInit => ({
    method,
    headers: { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })

  try {
    const lookup = await fetchFn(`${cfg.baseUrl}/api/v3/core/users/?username=${encodeURIComponent(username)}`, init('GET'))
    if (lookup.status === 403) {
      logger.warn('authentik user not deleted: token lacks view_user')
      return 'forbidden'
    }
    if (!lookup.ok) {
      logger.warn('authentik user lookup failed', { status: lookup.status })
      return 'error'
    }

    const data = (await lookup.json().catch(() => null)) as { results?: AuthentikUser[] } | null
    const user = data?.results?.find((u) => u.username.toLowerCase() === username.toLowerCase())
    if (!user) return 'not_found'

    const res = await writeAuthentikUser(cfg, user, { kind: 'delete' }, fetchFn)
    if (res.status === 403) {
      logger.warn('authentik user not deleted: token lacks delete_user')
      return 'forbidden'
    }
    if (res.status === 404) return 'not_found'
    if (!res.ok) {
      logger.warn('authentik user delete failed', { status: res.status })
      return 'error'
    }

    logger.info('authentik user deleted with its member', { username })
    return 'deleted'
  } catch (err) {
    if (err instanceof ProtectedAccountError) return 'forbidden'
    // Never log the original error: it can quote the URL
    logger.warn('authentik user not deleted: authentik unreachable')
    return 'error'
  }
}

export type AuthentikSetPasswordResult = 'set' | 'not_found'

/**
 * Sets the password of the authentik user `username` (needs "Reset Password",
 * authentik_core.reset_user_password, on the token, besides view_user).
 * authentik writes it back to LDAP through the LDAP source (sync_users_password)
 * and replaces its own password hash, so the old password stops working there.
 * 'not_found': authentik does not know the user (not synced yet).
 * Throws AuthentikError otherwise (message is fixed, never quotes the URL or password).
 */
export async function setAuthentikPassword(
  cfg: AuthentikConfig,
  username: string,
  password: string,
  fetchFn: Fetch = fetch
): Promise<AuthentikSetPasswordResult> {
  const headers = { Authorization: `Bearer ${cfg.token}`, Accept: 'application/json' }
  const call = async (url: string, init: RequestInit): Promise<Response> => {
    try {
      return await fetchFn(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    } catch {
      throw new AuthentikError('authentik unreachable', true)
    }
  }
  const fail = (res: Response, what: string): AuthentikError =>
    new AuthentikError(
      res.status === 403 ? `authentik token lacks the permission to ${what}` : `authentik answered HTTP ${res.status} (${what})`,
      false
    )

  const lookup = await call(`${cfg.baseUrl}/api/v3/core/users/?username=${encodeURIComponent(username)}`, { headers })
  if (!lookup.ok) throw fail(lookup, 'view users')
  const data = (await lookup.json().catch(() => null)) as { results?: AuthentikUser[] } | null
  const user = data?.results?.find((u) => u.username.toLowerCase() === username.toLowerCase())
  if (!user) return 'not_found'

  let res: Response
  try {
    res = await writeAuthentikUser(cfg, user, { kind: 'setPassword', password }, fetchFn)
  } catch (err) {
    if (err instanceof HTTPException) throw err
    throw new AuthentikError('authentik unreachable', true)
  }
  if (res.status === 404) return 'not_found'
  // 400: authentik's password policy or validation refused it
  if (!res.ok) throw fail(res, 'set the password (reset_user_password)')
  return 'set'
}
