// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

type GroupList = { enabled: boolean; groups: Array<{ name: string }> }

export const useGroupsStore = defineStore('groups', () => {
  const logger = useLogger('GroupsStore')

  const groups = ref<GroupList['groups']>([])
  /** Shows the navigation entry; the backend checks every request itself */
  const allowed = computed(() => groups.value.length > 0)

  async function fetchGroups(): Promise<void> {
    try {
      groups.value = (await useNuxtApp().$api<GroupList>('/groups')).groups
    } catch (err) {
      groups.value = []
      logger.error('Failed to fetch groups', err)
    }
  }

  return { groups, allowed, fetchGroups }
})
