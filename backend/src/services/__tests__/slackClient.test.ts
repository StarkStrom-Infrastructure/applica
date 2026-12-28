// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { fetchSlackUsers, SlackError } from '../slackClient'

const user = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name: id.toLowerCase(),
  profile: { email: `${id}@Example.org`, display_name: `Name ${id}` },
  ...extra,
})
const json = (body: unknown, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' }, ...init })

describe('fetchSlackUsers', () => {
  test('follows the cursor, lower-cases emails and flags guests and deactivated accounts', async () => {
    const urls: string[] = []
    const pages = [
      { ok: true, members: [user('U1'), user('U2', { deleted: true })], response_metadata: { next_cursor: 'abc=' } },
      { ok: true, members: [user('U3', { is_restricted: true }), user('U4', { is_ultra_restricted: true })], response_metadata: { next_cursor: '' } },
    ]
    const fetchFn = (async (url: string): Promise<Response> => {
      urls.push(url)
      return json(pages[urls.length - 1])
    }) as unknown as typeof fetch
    const users = await fetchSlackUsers('xoxb-test', { fetchFn })
    expect(urls.length).toBe(2)
    expect(urls[0]).not.toContain('cursor')
    expect(urls[1]).toContain('cursor=abc%3D')
    expect(users.map((u) => [u.id, u.email, u.deleted, u.guest])).toEqual([
      ['U1', 'u1@example.org', false, false],
      ['U2', 'u2@example.org', true, false],
      ['U3', 'u3@example.org', false, true],
      ['U4', 'u4@example.org', false, true],
    ])
    expect(users[0]?.name).toBe('Name U1')
  })

  test('ignores bots, apps and Slackbot', async () => {
    const fetchFn = (async (): Promise<Response> =>
      json({ ok: true, members: [user('U1'), user('U2', { is_bot: true }), user('U3', { is_app_user: true }), user('USLACKBOT')] })) as unknown as typeof fetch
    expect((await fetchSlackUsers('xoxb-test', { fetchFn })).map((u) => u.id)).toEqual(['U1'])
  })

  test('waits for Retry-After on 429 and tries again', async () => {
    const waits: number[] = []
    let calls = 0
    const fetchFn = (async (): Promise<Response> => {
      calls += 1
      return calls === 1 ? new Response('', { status: 429, headers: { 'retry-after': '7' } }) : json({ ok: true, members: [user('U1')] })
    }) as unknown as typeof fetch
    const users = await fetchSlackUsers('xoxb-test', { fetchFn, sleep: async (ms) => void waits.push(ms) })
    expect(users.length).toBe(1)
    expect(waits).toEqual([7000])
  })

  test('gives up when the rate limit stays', async () => {
    const fetchFn = (async (): Promise<Response> => new Response('', { status: 429 })) as unknown as typeof fetch
    await expect(fetchSlackUsers('xoxb-test', { fetchFn, sleep: async () => undefined, maxRetries: 2 })).rejects.toThrow(SlackError)
  })

  test('Slack errors and network failures never carry the token', async () => {
    const bad = (async (): Promise<Response> => json({ ok: false, error: 'invalid_auth' })) as unknown as typeof fetch
    await expect(fetchSlackUsers('xoxb-secret', { fetchFn: bad })).rejects.toThrow('invalid_auth')
    const down = (async (): Promise<Response> => {
      throw new Error('connect failed for Bearer xoxb-secret')
    }) as unknown as typeof fetch
    const err = await fetchSlackUsers('xoxb-secret', { fetchFn: down }).catch((e: Error) => e)
    expect((err as Error).message).not.toContain('xoxb-secret')
  })
})
