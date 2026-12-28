// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { createPinia, defineStore } from 'pinia'
import { createApp, ref } from 'vue'
import { dropSessionStores } from '../sessionStores'

const useUser = defineStore('user', () => ({ name: ref('') }))
const useList = defineStore('list', () => ({ rows: ref<string[]>([]) }))

describe('dropSessionStores', () => {
  test('a store used again starts empty, the kept one is untouched', () => {
    const pinia = createPinia()
    createApp({}).use(pinia)
    useUser(pinia).name = 'kept'
    useList(pinia).rows = ['someone']

    dropSessionStores('user', pinia)

    expect(useList(pinia).rows).toEqual([])
    expect(useUser(pinia).name).toBe('kept')
  })
})
