<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <el-dialog
    v-model="visible"
    :title="t('ldapUsers.batchDeleteDialog.title')"
    class="w-full max-w-lg m-4"
  >
    <div class="space-y-4">
      <div class="flex items-start gap-3">
        <el-icon :size="30" class="text-red-500 dark:text-red-400 shrink-0">
          <IconExclamationTriangle />
        </el-icon>
        <div>
          <p class="font-semibold text-text-color">
            {{ t('ldapUsers.batchDeleteDialog.confirmMessage', { count: usersToDelete.length }) }}
          </p>
          <p class="text-sm text-text-secondary mt-1">{{ t('ldapUsers.batchDeleteDialog.cannotUndo') }}</p>
        </div>
      </div>

      <div class="bg-surface-section rounded p-3 max-h-64 overflow-y-auto">
        <p class="text-sm font-semibold mb-2 text-text-color">{{ t('ldapUsers.batchDeleteDialog.usersToDelete') }}</p>
        <div class="space-y-2">
          <div
            v-for="user in usersToDelete"
            :key="user.uid"
            class="text-sm p-2 bg-surface-card rounded border border-surface-border"
          >
            <div class="font-mono text-text-color">{{ user.uid }}</div>
            <div class="text-text-secondary">
              {{ user.givenName }} {{ user.sn }}
            </div>
            <div class="text-text-secondary text-xs">{{ user.mail }}</div>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <el-button plain :icon="IconTimes" :disabled="loading" @click="visible = false">
        {{ t('common.actions.cancel') }}
      </el-button>
      <el-button type="danger" :icon="IconTrash" :loading="loading" @click="$emit('confirm')">
        {{ t('common.actions.delete') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { LdapUser } from '~/types/ldapUser'
// Explicit import needed: used as a template tag (<IconExclamationTriangle />)
// inside <el-icon>, which requires a local script binding to resolve as a
// component - Nuxt's utils/ auto-import only covers value-reference usages.
import { IconExclamationTriangle } from '~/utils/icons'

const { t } = useI18n()

type Props = {
  usersToDelete: LdapUser[]
  loading?: boolean
  visible?: boolean
}

type Emits = {
  (e: 'confirm'): void
  (e: 'update:visible', value: boolean): void
}

const props = withDefaults(defineProps<Props>(), {
  loading: false,
  visible: false,
})
const emit = defineEmits<Emits>()

const visible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value),
})
</script>
