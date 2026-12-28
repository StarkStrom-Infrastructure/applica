// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { LdapUser } from '~/types/ldapUser'

export type LdapUserUpdate = {
  mail: string
  givenName: string
  sn: string
  mobile?: string | null
  mailEnabled?: boolean
  confirmMailboxMail?: boolean
}

export type LdapUserFilter = {
  search?: string
  mail?: string
  uid?: string
  limit?: number
  membership?: 'exited' | 'orphan'
}

// High enough to fetch the whole LDAP user list in one request (no pagination UI yet)
const FETCH_ALL_LDAP_USERS_LIMIT = 1000

type BatchResult = { successful: string[]; failed: Array<{ uid: string; error: string }> }

// Failed requests are logged by the API plugin, without bodies or query strings
export const useLdapUsersStore = defineStore('ldapUsers', () => {
  const users = ref<LdapUser[]>([])
  const loading = ref(false)
  // memberUid count of the member group, only in answers to a membership filter
  const memberGroupSize = ref<number | null>(null)

  // Without a filter the whole list is asked for: a filter is the page's, not remembered here
  const fetchUsers = async (filter: LdapUserFilter = { limit: FETCH_ALL_LDAP_USERS_LIMIT }): Promise<LdapUser[]> => {
    loading.value = true
    try {
      const response = await useNuxtApp().$api<{ users?: LdapUser[]; memberGroupSize?: number }>('/ldap/users', {
        query: {
          ...filter,
        },
      })

      users.value = response.users || []
      memberGroupSize.value = response.memberGroupSize ?? null
      return users.value
    } finally {
      loading.value = false
    }
  }

  // Set a user's password (never kept in the store)
  const setPassword = async (uid: string, password: string): Promise<void> => {
    await useNuxtApp().$api(`/ldap/users/${encodeURIComponent(uid)}/password`, {
      method: 'PUT',
      body: { password },
    })
  }

  const updateUser = async (uid: string, update: LdapUserUpdate): Promise<LdapUser> => {
    const updated = await useNuxtApp().$api<LdapUser>(`/ldap/users/${encodeURIComponent(uid)}`, {
      method: 'PUT',
      body: update,
    })
    const index = users.value.findIndex((u) => u.uid === uid)
    if (index !== -1) {
      users.value[index] = updated
    }
    return updated
  }

  const deleteUser = async (uid: string): Promise<void> => {
    await useNuxtApp().$api(`/ldap/users/${encodeURIComponent(uid)}`, {
      method: 'DELETE',
    })
    users.value = users.value.filter((u) => u.uid !== uid)
  }

  const deleteUsersBatch = async (uids: string[]): Promise<BatchResult> => {
    const result = await useNuxtApp().$api<BatchResult>('/ldap/users/batch/delete', {
      method: 'POST',
      body: { uids },
    })
    users.value = users.value.filter((u) => !result.successful.includes(u.uid))
    return result
  }

  // Remove users from the member group (board only; the server re-checks every uid)
  const removeMemberGroupBatch = async (uids: string[]): Promise<BatchResult> => {
    const result = await useNuxtApp().$api<BatchResult>('/ldap/users/batch/remove-member-group', {
      method: 'POST',
      body: { uids },
    })
    // Removed users are no longer candidates
    users.value = users.value.map((u) =>
      result.successful.includes(u.uid) ? { ...u, membership: undefined, membershipEndDate: undefined } : u
    )
    return result
  }

  return {
    users,
    memberGroupSize,
    loading,
    fetchUsers,
    updateUser,
    setPassword,
    deleteUser,
    deleteUsersBatch,
    removeMemberGroupBatch,
  }
})
