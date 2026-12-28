// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Read-only client of the Slack Web API: the member list of the workspace
 * (`users.list`, scopes users:read and users:read.email). Nothing is written
 * to Slack; deactivating accounts is not possible with the nonprofit Pro plan
 * (no SCIM), the board does that in Slack's admin UI.
 */

export type SlackUser = {
  id: string
  name: string
  /** Real name from the profile (may differ from the display name) */
  realName?: string
  /** Lower case, null when the account has none */
  email: string | null
  deleted: boolean
  /** Single- or multi-channel guest */
  guest: boolean
}

/** A Slack call that failed; the message never contains the token */
export class SlackError extends Error {}

type Fetch = typeof fetch
type Options = {
  fetchFn?: Fetch
  sleep?: (ms: number) => Promise<void>
  timeoutMs?: number
  maxRetries?: number
}

const API = 'https://slack.com/api/users.list'
const PAGE_SIZE = 200
const MAX_PAGES = 100
const MAX_WAIT_MS = 60_000

type RawUser = {
  id?: string
  name?: string
  real_name?: string
  deleted?: boolean
  is_bot?: boolean
  is_app_user?: boolean
  is_restricted?: boolean
  is_ultra_restricted?: boolean
  profile?: { email?: string; display_name?: string; real_name?: string }
}
type Page = { ok: boolean; error?: string; members?: RawUser[]; response_metadata?: { next_cursor?: string } }

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Bots, apps and Slackbot are no people */
const isPerson = (u: RawUser): boolean => !u.is_bot && !u.is_app_user && u.id !== 'USLACKBOT'

function toUser(u: RawUser): SlackUser {
  const email = u.profile?.email?.trim().toLowerCase()
  return {
    id: String(u.id),
    name: u.profile?.display_name || u.profile?.real_name || u.real_name || u.name || '',
    realName: u.profile?.real_name || u.real_name || '',
    email: email || null,
    deleted: u.deleted === true,
    guest: u.is_restricted === true || u.is_ultra_restricted === true,
  }
}

async function fetchPage(token: string, cursor: string, o: Required<Options>): Promise<Page> {
  const url = `${API}?limit=${PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      res = await o.fetchFn(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(o.timeoutMs),
      })
    } catch {
      // Never carry the original error along: it can quote the request
      throw new SlackError('Slack unreachable')
    }
    if (res.status === 429) {
      if (attempt >= o.maxRetries) throw new SlackError('Slack rate limit not lifted in time')
      const seconds = Number(res.headers.get('retry-after'))
      await o.sleep(Math.min(Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000, MAX_WAIT_MS))
      continue
    }
    if (!res.ok) throw new SlackError(`Slack answered HTTP ${res.status}`)
    const page = (await res.json().catch(() => null)) as Page | null
    if (!page) throw new SlackError('Slack answered with invalid JSON')
    // Slack answers 200 with ok:false; the error code (invalid_auth, missing_scope) is no secret
    if (!page.ok) throw new SlackError(`Slack error: ${String(page.error ?? 'unknown').slice(0, 60)}`)
    return page
  }
}

/** All people of the workspace (deactivated and guests included, flagged) */
export async function fetchSlackUsers(token: string, options: Options = {}): Promise<SlackUser[]> {
  const o: Required<Options> = {
    fetchFn: options.fetchFn ?? fetch,
    sleep: options.sleep ?? wait,
    timeoutMs: options.timeoutMs ?? 15_000,
    maxRetries: options.maxRetries ?? 3,
  }
  const users: SlackUser[] = []
  let cursor = ''
  for (let pages = 0; pages < MAX_PAGES; pages++) {
    const page = await fetchPage(token, cursor, o)
    for (const raw of page.members ?? []) if (raw.id && isPerson(raw)) users.push(toUser(raw))
    cursor = page.response_metadata?.next_cursor ?? ''
    if (!cursor) return users
  }
  throw new SlackError('Slack member list too long')
}
