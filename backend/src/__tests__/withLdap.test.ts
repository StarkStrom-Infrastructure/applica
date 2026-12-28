// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, test } from 'bun:test'
import type { Client } from 'ldapts'

import { withLdap } from '../withLdap'

const state = { unbinds: 0, bindError: null as Error | null, unbindError: null as Error | null }
const client = { id: 'fake' }

// Injected instead of mock.module('../ldap'): module mocks leak into other test files
const connector = {
  getLdapClient: (): Promise<Client> => (state.bindError ? Promise.reject(state.bindError) : Promise.resolve(client as unknown as Client)),
  safeUnbind: (): Promise<void> => {
    state.unbinds++
    return state.unbindError ? Promise.reject(state.unbindError) : Promise.resolve()
  },
}

describe('withLdap', () => {
  beforeEach(() => {
    state.unbinds = 0
    state.bindError = null
    state.unbindError = null
  })

  test('hands the bound client to fn, returns its result and unbinds once', async () => {
    const result = await withLdap((c) => Promise.resolve((c as unknown) === client ? 'ok' : 'wrong client'), connector)
    expect(result).toBe('ok')
    expect(state.unbinds).toBe(1)
  })

  test('unbinds and rethrows the original error when fn throws', async () => {
    const boom = new Error('boom')
    await expect(withLdap(() => Promise.reject(boom), connector)).rejects.toBe(boom)
    expect(state.unbinds).toBe(1)
  })

  test('a bind failure propagates and there is nothing to unbind', async () => {
    state.bindError = new Error('LDAP unavailable')
    let called = false
    await expect(withLdap(() => { called = true; return Promise.resolve(1) }, connector)).rejects.toThrow('LDAP unavailable')
    expect(called).toBe(false)
    expect(state.unbinds).toBe(0)
  })
})
