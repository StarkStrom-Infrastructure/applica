<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <el-dialog
    v-model="visible"
    :title="t('members.linkLdapDialog.title')"
    class="w-full max-w-2xl m-4"
  >
    <div class="space-y-4">
      <i18n-t keypath="members.linkLdapDialog.description" tag="div" class="text-sm text-text-secondary">
        <template #name>
          <strong>{{ member?.firstName }} {{ member?.lastName }}</strong>
        </template>
      </i18n-t>

      <!-- Search LDAP Users -->
      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('members.linkLdapDialog.searchLabel') }}</label>
        <div class="flex gap-2">
          <el-input
            v-model="searchQuery"
            :aria-label="t('members.linkLdapDialog.searchPlaceholder')"
            :placeholder="t('members.linkLdapDialog.searchPlaceholder')"
            class="flex-1"
            @keyup="performSearch"
          />
          <el-button
            :icon="IconSearch"
            :aria-label="t('common.actions.search')"
            :loading="searching"
            @click="performSearch"
          />
        </div>
      </div>

      <!-- Auto-Suggestions -->
      <div v-if="suggestions.length > 0">
        <label class="block text-sm font-semibold mb-2">{{ t('members.linkLdapDialog.suggestionsLabel') }}</label>
        <div class="space-y-2">
          <el-button
            v-for="suggestion in suggestions"
            :key="suggestion.uid"
            class="w-full !justify-start"
            plain
            @click="selectUser(suggestion)"
          >
            {{ suggestion.givenName }} {{ suggestion.sn }} ({{ suggestion.uid }})
          </el-button>
        </div>
      </div>

      <!-- Search Results -->
      <div v-if="searchPerformed && searchResults.length > 0">
        <label class="block text-sm font-semibold mb-2">{{ t('members.linkLdapDialog.resultsLabel') }}</label>
        <div class="max-h-64 overflow-y-auto border border-surface-border rounded bg-surface-card">
          <table class="w-full text-sm text-text-color">
            <thead class="sticky top-0 bg-surface-section text-text-secondary">
              <tr>
                <th class="text-left px-3 py-2">{{ t('members.linkLdapDialog.columns.username') }}</th>
                <th class="text-left px-3 py-2">{{ t('members.linkLdapDialog.columns.name') }}</th>
                <th class="text-left px-3 py-2">{{ t('members.linkLdapDialog.columns.email') }}</th>
                <th class="text-center px-3 py-2">{{ t('members.linkLdapDialog.columns.action') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="user in searchResults"
                :key="user.uid"
                class="border-t border-surface-border hover:bg-surface-hover"
              >
                <td class="px-3 py-2">{{ user.uid }}</td>
                <td class="px-3 py-2">{{ user.givenName }} {{ user.sn }}</td>
                <td class="px-3 py-2">{{ user.mail }}</td>
                <td class="text-center px-3 py-2">
                  <el-button
                    type="success"
                    text
                    size="small"
                    :icon="IconCheck"
                    :aria-label="t('members.linkLdapDialog.select', { uid: user.uid })"
                    @click="selectUser(user)"
                  /></td>
              </tr>
            </tbody>
          </table>
        </div>
        <small v-if="searchResults.length === 0 && searchPerformed" class="text-text-secondary">
          {{ t('members.linkLdapDialog.noResults') }}
        </small>
      </div>

      <!-- Selected User -->
      <div v-if="selectedUser" class="p-3 bg-surface-section border border-surface-border rounded">
        <div class="font-semibold text-text-color mb-1">{{ t('members.linkLdapDialog.selectedUser.label') }}</div>
        <div class="text-sm text-text-color">
          <div><strong>{{ t('members.linkLdapDialog.selectedUser.username') }}</strong> {{ selectedUser.uid }}</div>
          <div><strong>{{ t('members.linkLdapDialog.selectedUser.name') }}</strong> {{ selectedUser.givenName }} {{ selectedUser.sn }}</div>
          <div><strong>{{ t('members.linkLdapDialog.selectedUser.email') }}</strong> {{ selectedUser.mail }}</div>
        </div>
      </div>

      <small v-if="errorMessage" class="text-[--el-color-danger]">{{ errorMessage }}</small>
    </div>

    <template #footer>
      <el-button plain :icon="IconTimes" @click="visible = false">
        {{ t('common.actions.cancel') }}
      </el-button>
      <el-button type="primary" :icon="IconLink" :loading="linking" :disabled="!selectedUser" @click="linkUser">
        {{ t('members.linkLdapDialog.linkButton') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Member } from '~/types/member'
import type { LdapUser } from '~/types/ldapUser'

const { t } = useI18n()

type Props = {
  visible?: boolean
  member?: Member | null
}

type Emits = {
  (e: 'update:visible', value: boolean): void
  (e: 'linked', uid: string): void
}

const props = withDefaults(defineProps<Props>(), {
  visible: false,
  member: null,
})

const emit = defineEmits<Emits>()
const { $api } = useNuxtApp()

const searchQuery = ref('')
const searchResults = ref<LdapUser[]>([])
const suggestions = ref<LdapUser[]>([])
const selectedUser = ref<LdapUser | null>(null)
const searching = ref(false)
const linking = ref(false)
const searchPerformed = ref(false)
const errorMessage = ref('')

const visible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value),
})

const performSearch = async (): Promise<void> => {
  if (!searchQuery.value.trim()) {
    searchResults.value = []
    suggestions.value = []
    searchPerformed.value = false
    return
  }

  searching.value = true
  errorMessage.value = ''
  try {
    const results = await $api<LdapUser[]>('/members/ldap/search', {
      query: { search: searchQuery.value, limit: '20' },
    })
    searchResults.value = results
    searchPerformed.value = true

    // Show first 3 results as suggestions
    suggestions.value = results.slice(0, 3)
  } catch (err) {
    errorMessage.value = apiErrorMessage(err) || t('members.linkLdapDialog.errors.searchFailed')
  } finally {
    searching.value = false
  }
}

const selectUser = (user: LdapUser): void => {
  selectedUser.value = user
  errorMessage.value = ''
}

const linkUser = async (): Promise<void> => {
  if (!selectedUser.value || !props.member) return

  linking.value = true
  errorMessage.value = ''
  try {
    await $api(`/members/${props.member.id}/link-ldap`, {
      method: 'POST',
      body: { ldapUid: selectedUser.value.uid },
    })

    emit('linked', selectedUser.value.uid)
    visible.value = false
  } catch (err) {
    errorMessage.value = apiErrorMessage(err) || t('members.linkLdapDialog.errors.linkFailed')
  } finally {
    linking.value = false
  }
}
</script>
