import { logger } from '../common/logger'
import { authentikConfig } from './authentikRecovery'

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
  process.env['AUTHENTIK_DELETE_USERS']?.trim().toLowerCase() === 'true' && authentikConfig() !== null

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

    const data = (await lookup.json().catch(() => null)) as { results?: { pk: number; username: string }[] } | null
    const user = data?.results?.find((u) => u.username.toLowerCase() === username.toLowerCase())
    if (!user) return 'not_found'

    const res = await fetchFn(`${cfg.baseUrl}/api/v3/core/users/${encodeURIComponent(String(user.pk))}/`, init('DELETE'))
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
  } catch {
    // Never log the original error: it can quote the URL
    logger.warn('authentik user not deleted: authentik unreachable')
    return 'error'
  }
}
