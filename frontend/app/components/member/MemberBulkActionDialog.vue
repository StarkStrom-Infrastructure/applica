<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <el-dialog
    v-model="visible"
    :title="action === 'terminate' ? t('members.bulkDialog.terminateTitle') : t('members.bulkDialog.deleteTitle')"
    :close-on-click-modal="false"
    class="w-full max-w-lg m-4"
  >
    <div class="space-y-4">
      <div class="flex items-start gap-3">
        <el-icon :size="30" class="text-[--el-color-danger] shrink-0">
          <IconExclamationTriangle />
        </el-icon>
        <div>
          <p class="font-semibold text-text-color">
            {{ action === 'terminate'
              ? t('members.bulkDialog.terminateMessage', affected.length)
              : t('members.bulkDialog.deleteMessage', affected.length) }}
          </p>
          <p v-if="action === 'delete'" class="text-sm text-text-secondary mt-1">
            {{ t('members.bulkDialog.cannotUndo') }}
          </p>
        </div>
      </div>

      <el-alert
        v-if="isAllActive"
        type="error"
        :title="t('members.bulkDialog.allActiveWarning')"
        :closable="false"
        show-icon
      />
      <el-alert
        v-if="hiddenCount > 0"
        type="warning"
        :title="t('members.bulkDialog.hiddenWarning', hiddenCount)"
        :closable="false"
        show-icon
      />
      <el-alert
        v-if="action === 'delete' && ldapCount > 0"
        type="warning"
        :title="t('members.bulkDialog.ldapWarning', ldapCount)"
        :closable="false"
        show-icon
      />
      <el-alert
        v-if="affected.length === 0"
        type="info"
        :title="t('members.bulkDialog.nothingToDo')"
        :closable="false"
        show-icon
      />

      <div v-if="action === 'terminate' && affected.length > 0">
        <label for="bulk-end-date" class="block text-sm font-semibold mb-2">{{ t('members.bulkDialog.dateLabel') }}</label>
        <el-date-picker id="bulk-end-date" v-model="endDate" format="YYYY-MM-DD" :clearable="false" class="w-full" />
      </div>

      <div v-if="affected.length > 0" class="bg-surface-section rounded p-3 max-h-64 overflow-y-auto">
        <p class="text-sm font-semibold mb-2 text-text-color">
          {{ t('members.bulkDialog.affectedList') }} ({{ affected.length }})
        </p>
        <ul class="list-none m-0 p-0 space-y-1">
          <li
            v-for="member in affected"
            :key="member.id"
            class="text-sm px-2 py-1 bg-surface-card rounded border border-surface-border flex gap-2"
          >
            <span class="font-mono text-text-secondary w-14 shrink-0">{{ member.membershipNumber || '-' }}</span>
            <span class="text-text-color">{{ member.lastName }}, {{ member.firstName }}</span>
            <span v-if="action === 'delete' && member.ldapUid" class="ml-auto font-mono text-xs text-text-secondary">
              {{ member.ldapUid }}
            </span>
          </li>
        </ul>
      </div>

      <p v-if="skipped.length > 0 && affected.length > 0" class="text-sm text-text-secondary">
        {{ t('members.bulkDialog.skipped', { count: skipped.length }) }}
      </p>

      <template v-if="affected.length > 0">
        <el-checkbox v-if="needsReviewCheck" v-model="reviewed">
          {{ t('members.bulkDialog.reviewedLabel') }}
        </el-checkbox>
        <div>
          <label for="bulk-confirm-count" class="block text-sm font-semibold mb-2">
            {{ t('members.bulkDialog.confirmLabel', { count: affected.length }) }}
          </label>
          <el-input
            id="bulk-confirm-count"
            v-model="confirmText"
            inputmode="numeric"
            autocomplete="off"
            class="w-32"
          />
        </div>
      </template>
    </div>

    <template #footer>
      <el-button plain :icon="IconTimes" :disabled="loading" @click="visible = false">
        {{ t('common.actions.cancel') }}
      </el-button>
      <el-button
        type="danger"
        :icon="action === 'terminate' ? IconBan : IconTrash"
        :loading="loading"
        :disabled="!canConfirm"
        @click="submit"
      >
        {{ action === 'terminate'
          ? t('members.bulkDialog.confirmTerminate', affected.length)
          : t('members.bulkDialog.confirmDelete', affected.length) }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Member } from '~/types/member'
// Explicit import needed: used as a template tag inside <el-icon> (see
// BatchDeleteConfirmDialog.vue)
import { IconExclamationTriangle } from '~/utils/icons'

export type BulkAction = 'terminate' | 'delete'

// Above this many members the user must additionally tick "I have reviewed
// the list" - typing the count alone is too easy to do on autopilot
const REVIEW_CHECK_THRESHOLD = 5

type Props = {
  action: BulkAction
  members: Member[]
  // Selected members not visible in the table right now (other page/filter)
  hiddenCount?: number
  activeMembersCount?: number | null
  visible?: boolean
}

type Emits = {
  (e: 'update:visible', value: boolean): void
  (e: 'done'): void
}

const props = withDefaults(defineProps<Props>(), {
  hiddenCount: 0,
  activeMembersCount: null,
  visible: false,
})
const emit = defineEmits<Emits>()

const { t } = useI18n()
const store = useMembersStore()
const notify = useNotification()

const visible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value),
})

const endDate = ref<Date>(computeStatutoryEndDate())
const confirmText = ref('')
const reviewed = ref(false)
const loading = ref(false)

// Already terminated members are never touched again (the backend enforces
// this as well), so they don't count towards the confirmation
const affected = computed(() =>
  props.action === 'terminate' ? props.members.filter((m) => !m.membershipEndDate) : props.members
)
const skipped = computed(() =>
  props.action === 'terminate' ? props.members.filter((m) => m.membershipEndDate) : []
)
const ldapCount = computed(() => affected.value.filter((m) => m.ldapUid).length)
const isAllActive = computed(
  () =>
    props.action === 'terminate' &&
    !!props.activeMembersCount &&
    affected.value.length >= props.activeMembersCount
)
const needsReviewCheck = computed(
  () => affected.value.length > REVIEW_CHECK_THRESHOLD || props.hiddenCount > 0 || isAllActive.value
)

const canConfirm = computed(
  () =>
    affected.value.length > 0 &&
    confirmText.value.trim() === String(affected.value.length) &&
    (!needsReviewCheck.value || reviewed.value) &&
    (props.action !== 'terminate' || !!endDate.value)
)

async function submit(): Promise<void> {
  if (!canConfirm.value || loading.value) return

  const ids = affected.value.map((m) => m.id)
  loading.value = true
  try {
    if (props.action === 'terminate') {
      const result = await store.bulkTerminateMemberships(ids, toIsoDate(new Date(endDate.value)), ids.length)
      let message = t('members.page.bulk.notify.terminated', result.terminated)
      if (result.skippedIds.length > 0) {
        message += ` ${t('members.page.bulk.notify.terminatedSkipped', { count: result.skippedIds.length })}`
      }
      notify.success(message)
    } else {
      const result = await store.bulkDeleteMembers(ids, ids.length)
      if (result.failed.length > 0) {
        notify.error(
          `${t('members.page.bulk.notify.deleted', result.deleted)}. ${t('members.page.bulk.notify.deleteFailed', { count: result.failed.length })}`
        )
      } else {
        notify.success(t('members.page.bulk.notify.deleted', result.deleted))
      }
    }
    emit('done')
    visible.value = false
  } catch (err: any) {
    notify.error(apiErrorMessage(err) || t('members.page.bulk.notify.failed'))
  } finally {
    loading.value = false
  }
}
</script>
