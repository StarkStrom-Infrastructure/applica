// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { logger } from '../common/logger'
import { authentikConfig } from './authentikRecovery'
import { ProtectedAccountError, writeAuthentikUser, type AuthentikUser } from './protectedAccounts'

/**
 * authentik side of the account lifecycle (services/accountLifecycle.ts): list
 * the active internal users and switch one on or off. Needs view_user and
 * change_user on the token; never deletes. Failures are counted by the caller,
 * the log line carries no names and never the original error (it can quote the URL).
 */

const REQUEST_TIMEOUT_MS = 10_000
const PAGE_SIZE = 200
const MAX_PAGES = 50

type Fetch = typeof fetch

export type AuthentikAccount = {
  pk: number
  username: string
  lastLogin: Date | null
  dateJoined: Date | null
  isSuperuser: boolean
}

export type AuthentikSetActiveResult = 'changed' | 'not_found' | 'forbidden' | 'error'

const headers = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
  Accept: 'application/json',
  'Content-Type': 'application/json',
})

const toDate = (v: unknown): Date | null => {
  if (typeof v !== 'string') return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}

/** Active internal users; null when authentik is not configured or a call failed (never a partial list) */
export async function listActiveAuthentikAccounts(fetchFn: Fetch = fetch): Promise<AuthentikAccount[] | null> {
  const cfg = authentikConfig()
  if (!cfg) return null
  const out: AuthentikAccount[] = []
  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await fetchFn(
        `${cfg.baseUrl}/api/v3/core/users/?is_active=true&type=internal&page_size=${PAGE_SIZE}&page=${page}`,
        { method: 'GET', headers: headers(cfg.token), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
      )
      if (!res.ok) {
        logger.warn('authentik user list failed', { status: res.status })
        return null
      }
      const data = (await res.json().catch(() => null)) as {
        pagination?: { next?: number }
        results?: Array<Record<string, unknown>>
      } | null
      if (!data?.results) return null
      for (const u of data.results) {
        if (typeof u['pk'] !== 'number' || typeof u['username'] !== 'string') continue
        out.push({
          pk: u['pk'],
          username: u['username'],
          lastLogin: toDate(u['last_login']),
          dateJoined: toDate(u['date_joined']),
          isSuperuser: u['is_superuser'] === true,
        })
      }
      if (!data.pagination?.next) return out
    }
    logger.warn('authentik user list longer than expected, not used')
    return null
  } catch {
    logger.warn('authentik user list failed: authentik unreachable')
    return null
  }
}

/** Sets is_active of the user with this exact username (the user is kept, so this is reversible) */
export async function setAuthentikActive(
  username: string,
  active: boolean,
  fetchFn: Fetch = fetch
): Promise<AuthentikSetActiveResult> {
  const cfg = authentikConfig()
  if (!cfg) return 'error'
  try {
    const lookup = await fetchFn(`${cfg.baseUrl}/api/v3/core/users/?username=${encodeURIComponent(username)}`, {
      method: 'GET',
      headers: headers(cfg.token),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (lookup.status === 403) return 'forbidden'
    if (!lookup.ok) return 'error'
    const data = (await lookup.json().catch(() => null)) as { results?: AuthentikUser[] } | null
    const user = data?.results?.find((u) => u.username.toLowerCase() === username.toLowerCase())
    if (!user) return 'not_found'
    const res = await writeAuthentikUser(cfg, user, { kind: 'setActive', active }, fetchFn)
    if (res.status === 403) return 'forbidden'
    if (res.status === 404) return 'not_found'
    return res.ok ? 'changed' : 'error'
  } catch (err) {
    if (err instanceof ProtectedAccountError) return 'forbidden'
    logger.warn('authentik user not changed: authentik unreachable')
    return 'error'
  }
}

/** Read only: state of the user with this exact username; null when not known (failed call) */
export async function getAuthentikState(
  username: string,
  fetchFn: Fetch = fetch
): Promise<'active' | 'inactive' | 'superuser' | 'not_found' | null> {
  const cfg = authentikConfig()
  if (!cfg) return null
  try {
    const res = await fetchFn(`${cfg.baseUrl}/api/v3/core/users/?username=${encodeURIComponent(username)}`, {
      method: 'GET',
      headers: headers(cfg.token),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    if (!res.ok) return null
    const data = (await res.json().catch(() => null)) as {
      results?: { username: string; is_active?: unknown; is_superuser?: unknown }[]
    } | null
    if (!data?.results) return null
    const user = data.results.find((u) => u.username.toLowerCase() === username.toLowerCase())
    if (!user) return 'not_found'
    if (user.is_superuser === true) return 'superuser'
    if (typeof user.is_active !== 'boolean') return null
    return user.is_active ? 'active' : 'inactive'
  } catch {
    logger.warn('authentik user not read: authentik unreachable')
    return null
  }
}
