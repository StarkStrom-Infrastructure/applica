// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, describe, expect, test } from 'bun:test'

const globals = globalThis as Record<string, unknown>
const saved = { define: globals.defineNuxtPlugin, user: globals.useUserStore }
afterAll(() => {
  globals.defineNuxtPlugin = saved.define
  globals.useUserStore = saved.user
})

async function startWith(statusCode: number): Promise<boolean> {
  let loggedOut = false
  globals.defineNuxtPlugin = (setup: unknown) => setup
  globals.useUserStore = () => ({
    isLoggedIn: false,
    verify: async () => {
      throw Object.assign(new Error('failed'), { statusCode })
    },
    logout: () => {
      loggedOut = true
    },
  })
  const plugin = (await import('../../plugins/auth')).default as unknown as () => Promise<void>
  await plugin()
  return loggedOut
}

describe('auth plugin', () => {
  test('a refused token ends the session', async () => {
    expect(await startWith(401)).toBe(true)
  })

  test('an unreachable or failing backend keeps it', async () => {
    expect(await startWith(429)).toBe(false)
    expect(await startWith(503)).toBe(false)
  })
})
