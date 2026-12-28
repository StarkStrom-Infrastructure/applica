// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { ofetch } from 'ofetch'
import { useI18n } from 'vue-i18n'

/**
 * The API plugin's error hook runs outside any component setup. If it throws
 * there, callers get that error instead of the FetchError and lose the status
 * (the mailbox confirmation of the LDAP user edit hangs on a 409).
 */
const notifications: Array<{ type: string; message: string }> = []
mock.module('element-plus', () => ({
  ElNotification: (n: { type: string; message: string }) => notifications.push(n),
}))

type Api = (path: string, options?: { method?: string; body?: unknown }) => Promise<unknown>

let api: Api
let server: ReturnType<typeof Bun.serve>
const globals = globalThis as Record<string, unknown>
const saved = new Map<string, unknown>()

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    fetch: (req) => Response.json({ message: 'x' }, { status: Number(new URL(req.url).searchParams.get('status')) }),
  })
  const logger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  const nuxtApp = {
    $i18n: { locale: { value: 'de' }, t: (key: string) => key },
    runWithContext: (fn: () => unknown) => fn(),
  }
  const stubs: Record<string, unknown> = {
    $fetch: ofetch,
    defineNuxtPlugin: (setup: unknown) => setup,
    navigateTo: () => {},
    useI18n, // the real one: throws outside setup
    useLogger: () => logger,
    useNuxtApp: () => nuxtApp,
    useRoute: () => ({ path: '/' }),
    useRuntimeConfig: () => ({ public: { apiBaseURL: `http://localhost:${server.port}/api` } }),
    useUserStore: () => ({ token: '', logout: () => {} }),
  }
  for (const [key, value] of Object.entries(stubs)) {
    saved.set(key, globals[key])
    globals[key] = value
  }
  globals.useNotification = (await import('../../composables/useNotification')).useNotification
  const plugin = (await import('../../plugins/api')).default as unknown as (app: unknown) => { provide: { api: Api } }
  api = plugin(nuxtApp).provide.api
})

afterAll(() => {
  void server.stop(true)
  for (const [key, value] of saved) globals[key] = value
  delete globals.useNotification
})

beforeEach(() => {
  notifications.length = 0
})

const statusOf = async (path: string, method: string): Promise<unknown> => {
  try {
    await api(path, { method })
    return 'no error'
  } catch (err) {
    return (err as { statusCode?: number }).statusCode
  }
}

describe('API error hook', () => {
  test('callers get the status, the user one generic message', async () => {
    expect(await statusOf('/members/1?status=403', 'PUT')).toBe(403)
    expect(notifications.map((n) => n.message)).toEqual(['notify.api.genericError'])
  })

  test('mailbox conflict of the LDAP user edit: status passed on, no error message', async () => {
    expect(await statusOf('/ldap/users/jdoe?status=409', 'PUT')).toBe(409)
    expect(notifications).toEqual([])
  })

  test('other conflicts still show the generic message', async () => {
    expect(await statusOf('/members/1?status=409', 'PUT')).toBe(409)
    expect(notifications).toHaveLength(1)
  })
})
