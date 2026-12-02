import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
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

export const useLdapUsersStore = defineStore('ldapUsers', () => {
  const logger = useLogger('LdapUsersStore')
  const users = ref<LdapUser[]>([])
  const loading = ref(false)
  // memberUid count of the member group, only in answers to a membership filter
  const memberGroupSize = ref<number | null>(null)
  const error = ref<string | null>(null)
  const selectedUserIds = ref<Set<string>>(new Set())
  const currentFilter = ref<LdapUserFilter>({
    limit: FETCH_ALL_LDAP_USERS_LIMIT,
  })

  // Get all users with optional filter
  const fetchUsers = async (filter?: LdapUserFilter): Promise<LdapUser[]> => {
    loading.value = true
    error.value = null

    try {
      const filterParams = filter || currentFilter.value
      currentFilter.value = filterParams

      const response = await useNuxtApp().$api<{ users?: LdapUser[]; memberGroupSize?: number }>('/ldap/users', {
        query: {
          ...filterParams,
        },
      })

      users.value = response.users || []
      memberGroupSize.value = response.memberGroupSize ?? null
      return users.value
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch users'
      error.value = message
      logger.error('Failed to fetch LDAP users', err)
      throw err
    } finally {
      loading.value = false
    }
  }

  // Get single user by UID
  const fetchUserByUid = async (uid: string): Promise<LdapUser | null> => {
    try {
      return await useNuxtApp().$api<LdapUser>(`/ldap/users/${uid}`)
    } catch (err) {
      logger.error('Failed to fetch user', { uid, err })
      return null
    }
  }

  // Set a user's password (never kept in the store)
  const setPassword = async (uid: string, password: string): Promise<void> => {
    await useNuxtApp().$api(`/ldap/users/${encodeURIComponent(uid)}/password`, {
      method: 'PUT',
      body: { password },
    })
  }

  // Update user
  const updateUser = async (uid: string, update: LdapUserUpdate): Promise<LdapUser> => {
    try {
      const updated = await useNuxtApp().$api<LdapUser>(`/ldap/users/${uid}`, {
        method: 'PUT',
        body: update,
      })

      // Update in local store
      const index = users.value.findIndex((u) => u.uid === uid)
      if (index !== -1) {
        users.value[index] = updated
      }

      return updated
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update user'
      error.value = message
      // Only the message: the error also carries the request body, which
      // may contain a new password
      logger.error('Failed to update user', { uid, message })
      throw err
    }
  }

  // Delete single user
  const deleteUser = async (uid: string): Promise<void> => {
    try {
      await useNuxtApp().$api(`/ldap/users/${uid}`, {
        method: 'DELETE',
      })

      // Remove from local store
      users.value = users.value.filter((u) => u.uid !== uid)
      selectedUserIds.value.delete(uid)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete user'
      error.value = message
      logger.error('Failed to delete user', { uid, err })
      throw err
    }
  }

  // Delete multiple users
  const deleteUsersBatch = async (uids: string[]): Promise<{ successful: string[]; failed: Array<{ uid: string; error: string }> }> => {
    try {
      const result = await useNuxtApp().$api<{ successful: string[]; failed: Array<{ uid: string; error: string }> }>('/ldap/users/batch/delete', {
        method: 'POST',
        body: { uids },
      })

      // Remove successfully deleted from local store
      users.value = users.value.filter((u) => !result.successful.includes(u.uid))
      selectedUserIds.value.forEach((uid) => {
        if (result.successful.includes(uid)) {
          selectedUserIds.value.delete(uid)
        }
      })

      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete users'
      error.value = message
      logger.error('Failed to batch delete users', err)
      throw err
    }
  }

  // Remove users from the member group (board only; the server re-checks every uid)
  const removeMemberGroupBatch = async (uids: string[]): Promise<{ successful: string[]; failed: Array<{ uid: string; error: string }> }> => {
    try {
      const result = await useNuxtApp().$api<{ successful: string[]; failed: Array<{ uid: string; error: string }> }>('/ldap/users/batch/remove-member-group', {
        method: 'POST',
        body: { uids },
      })

      // Removed users are no longer candidates
      users.value = users.value.map((u) =>
        result.successful.includes(u.uid) ? { ...u, membership: undefined, membershipEndDate: undefined } : u
      )

      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to remove users from the member group'
      error.value = message
      logger.error('Failed to remove users from the member group', err)
      throw err
    }
  }

  // Selection management
  const toggleUserSelection = (uid: string): void => {
    if (selectedUserIds.value.has(uid)) {
      selectedUserIds.value.delete(uid)
    } else {
      selectedUserIds.value.add(uid)
    }
  }

  const selectAllUsers = (): void => {
    users.value.forEach((u) => selectedUserIds.value.add(u.uid))
  }

  const deselectAllUsers = (): void => {
    selectedUserIds.value.clear()
  }

  // Computed properties
  const selectedUsers = computed(() => {
    return Array.from(selectedUserIds.value)
  })

  const hasSelection = computed(() => {
    return selectedUserIds.value.size > 0
  })

  const selectedCount = computed(() => {
    return selectedUserIds.value.size
  })

  // Search/filter shorthand
  const searchUsers = async (searchTerm: string): Promise<LdapUser[]> => {
    return fetchUsers({
      ...currentFilter.value,
      search: searchTerm,
    })
  }

  // Clear state
  const reset = (): void => {
    users.value = []
    loading.value = false
    error.value = null
    selectedUserIds.value.clear()
    currentFilter.value = { limit: FETCH_ALL_LDAP_USERS_LIMIT }
  }

  return {
    // State
    users,
    memberGroupSize,
    loading,
    error,
    selectedUserIds,
    currentFilter,

    // Methods
    fetchUsers,
    fetchUserByUid,
    updateUser,
    setPassword,
    deleteUser,
    deleteUsersBatch,
    removeMemberGroupBatch,
    toggleUserSelection,
    selectAllUsers,
    deselectAllUsers,
    searchUsers,
    reset,

    // Computed
    selectedUsers,
    hasSelection,
    selectedCount,
  }
})
