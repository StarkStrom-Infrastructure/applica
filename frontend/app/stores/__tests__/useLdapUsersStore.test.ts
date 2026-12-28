// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createPinia, defineStore, setActivePinia } from 'pinia'
import { computed, ref } from 'vue'

const calls: Array<{ path: string; options?: { query?: Record<string, unknown> } }> = []
const globals = globalThis as Record<string, unknown>
const saved = new Map<string, unknown>()

beforeAll(() => {
  const stubs: Record<string, unknown> = {
    defineStore,
    ref,
    computed,
    useLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
    useNuxtApp: () => ({
      $api: async (path: string, options?: { query?: Record<string, unknown> }) => {
        calls.push({ path, options })
        return { users: [] }
      },
    }),
  }
  for (const [key, value] of Object.entries(stubs)) {
    saved.set(key, globals[key])
    globals[key] = value
  }
  setActivePinia(createPinia())
})

afterAll(() => {
  for (const [key, value] of saved) globals[key] = value
})

describe('LDAP users store', () => {
  test('a request without a filter does not repeat the previous one', async () => {
    const { useLdapUsersStore } = await import('../useLdapUsersStore')
    const store = useLdapUsersStore()
    await store.fetchUsers({ limit: 10000, membership: 'exited' })
    await store.fetchUsers()
    expect(calls.at(-1)?.options?.query).toEqual({ limit: 1000 })
  })

  test('a uid cannot change which account a request addresses', async () => {
    const { useLdapUsersStore } = await import('../useLdapUsersStore')
    await useLdapUsersStore().deleteUser('a#b')
    expect(calls.at(-1)?.path).toBe('/ldap/users/a%23b')
  })
})
