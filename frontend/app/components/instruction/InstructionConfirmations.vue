<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
/** Signed instructions waiting for an instructor (or the board) to confirm that the instruction took place. */
import type { PendingConfirmation } from '~/types/instructions'

const { t, d } = useI18n()
const store = useInstructionsStore()
const notify = useNotification()
const { confirm } = useConfirm()

const items = ref<PendingConfirmation[]>([])
const loading = ref(false)

async function load(): Promise<void> {
  loading.value = true
  try {
    items.value = await store.fetchPending()
  } catch {
    notify.error(t('instructions.confirmations.loadFailed'))
  } finally {
    loading.value = false
  }
}
onMounted(load)

async function act(row: PendingConfirmation, kind: 'confirm' | 'reject'): Promise<void> {
  try {
    if (kind === 'reject') {
      await confirm(t('instructions.confirmations.rejectText'), t('instructions.confirmations.reject'))
    }
    await (kind === 'confirm' ? store.confirm(row.id) : store.reject(row.id))
    await load()
  } catch (err) {
    if (err === 'cancel') return
    notify.error(
      (err as { statusCode?: number })?.statusCode === 403 ? t('instructions.confirmations.own') : t('instructions.confirmations.failed')
    )
  }
}
</script>

<template>
  <div>
    <p class="text-sm opacity-80 mt-0">{{ t('instructions.confirmations.hint') }}</p>
    <el-table v-loading="loading" :data="items" stripe>
      <template #empty>{{ t('instructions.confirmations.empty') }}</template>
      <el-table-column :label="t('instructions.columns.member')" min-width="160">
        <template #default="{ row }">{{ row.firstName }} {{ row.lastName }} {{ row.membershipNumber ? `(${row.membershipNumber})` : '' }}</template>
      </el-table-column>
      <el-table-column :label="t('instructions.columns.instruction')" min-width="160">
        <template #default="{ row }">{{ row.instructionName }} ({{ t('instructions.my.version', { version: row.version }) }})</template>
      </el-table-column>
      <el-table-column :label="t('instructions.columns.signed')" min-width="140">
        <template #default="{ row }">{{ row.signedPlace }}, {{ d(new Date(row.signedAt), 'short') }}</template>
      </el-table-column>
      <el-table-column width="220">
        <template #default="{ row }">
          <el-button type="primary" size="small" @click="act(row as PendingConfirmation, 'confirm')">{{ t('instructions.confirmations.confirm') }}</el-button>
          <el-button size="small" @click="act(row as PendingConfirmation, 'reject')">{{ t('instructions.confirmations.reject') }}</el-button>
        </template>
      </el-table-column>
    </el-table>
  </div>
</template>
