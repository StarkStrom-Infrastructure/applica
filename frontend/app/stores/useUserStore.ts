// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
import { defineStore } from 'pinia'
import type { LoginResponse, User, VerifyResponse } from '~/types/auth'

export const useUserStore = defineStore('user', () => {
  const $user = ref<User | null>(null)
  const $isLoggedIn = computed(() => !!$user.value)

  /** A club member without portal access (self-service) */
  const $isMember = computed(() => $user.value?.role === 'member')

  /** Board members only: readable bank data and changing it (the backend enforces it) */
  const $isBoard = computed(() => $user.value?.isBoard === true)

  const jwtToken = useCookie<string | null>('jwtToken', {
    sameSite: 'lax',
    secure: !import.meta.dev,
    default: () => null,
  })

  async function login(userName: string, password: string): Promise<void> {
    const response = await useNuxtApp().$api<LoginResponse>('/auth/login', {
      method: 'POST',
      body: { userName, password },
    })

    jwtToken.value = response.token
    $user.value = response.user
  }

  async function verify(): Promise<void> {
    if (jwtToken.value) {
      const response = await useNuxtApp().$api<VerifyResponse>('/auth/verify')

      $user.value = response.user
    }
  }

  function logout(): void {
    jwtToken.value = null
    $user.value = null
    dropSessionStores('user')
  }

  return {
    user: $user,
    token: jwtToken,
    isLoggedIn: $isLoggedIn,
    isMember: $isMember,
    isBoard: $isBoard,
    login,
    logout,
    verify,
  }
})
