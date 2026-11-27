<template>
  <div>
    <el-card class="m-4">
      <el-alert v-if="!userStore.isBoard" type="warning" :title="t('auditLog.noAccess')" :closable="false" show-icon />
      <template v-else>
        <div class="flex flex-wrap items-center justify-between gap-2 pb-4">
          <h1 class="text-xl font-bold m-0">{{ t('auditLog.title') }}</h1>
          <div class="flex flex-wrap gap-2">
            <el-select
              v-model="action"
              clearable
              filterable
              class="w-64"
              :placeholder="t('auditLog.allActions')"
              :aria-label="t('auditLog.columns.action')"
            >
              <el-option v-for="a in ACTIONS" :key="a" :label="a" :value="a" />
            </el-select>
            <el-date-picker
              v-model="range"
              type="daterange"
              :start-placeholder="t('auditLog.rangeStart')"
              :end-placeholder="t('auditLog.rangeEnd')"
              :aria-label="t('auditLog.range')"
              value-format="YYYY-MM-DD"
            />
          </div>
        </div>
        <p class="text-sm text-text-secondary mt-0">{{ t('auditLog.hint') }}</p>

        <el-table v-loading="loading" :data="items" stripe>
          <template #empty>{{ t('auditLog.empty') }}</template>
          <el-table-column :label="t('auditLog.columns.time')" width="170">
            <template #default="{ row }">{{ d(new Date(row.createdAt), 'long') }}</template>
          </el-table-column>
          <el-table-column prop="action" :label="t('auditLog.columns.action')" min-width="230" />
          <el-table-column prop="actorUid" :label="t('auditLog.columns.actor')" width="140" />
          <el-table-column :label="t('auditLog.columns.target')" min-width="140">
            <template #default="{ row }">{{ targetLabel(row as AuditLogEntry) }}</template>
          </el-table-column>
          <el-table-column :label="t('auditLog.columns.details')" min-width="200">
            <template #default="{ row }">{{ row.details ? JSON.stringify(row.details) : '' }}</template>
          </el-table-column>
        </el-table>

        <el-pagination
          v-model:current-page="page"
          class="mt-4 justify-end"
          layout="prev, pager, next"
          :page-size="PAGE_SIZE"
          :total="total"
        />
      </template>
    </el-card>
  </div>
</template>

<script setup lang="ts">
/** The board's view of the persisted audit trail, newest first (GET /audit-log). */
import { onMounted, ref, watch } from 'vue'
import type { AuditLogEntry, AuditLogPage } from '~/types/auditLog'

definePageMeta({ middleware: 'authorized' })

const PAGE_SIZE = 50
const ACTIONS = [
  'BANK_DETAILS_EXPORTED',
  'APPLICATION_BANK_DETAILS_READ',
  'MEMBER_CREATED',
  'MEMBER_UPDATED',
  'MEMBERS_IMPORTED',
  'MEMBER_SELF_UPDATED',
  'MEMBER_PUBLICATION_CONSENT_CHANGED',
  'MEMBER_DELETED',
  'MEMBER_LDAP_LINKED',
  'MEMBER_LDAP_UNLINKED',
  'LDAP_USER_CREATED',
  'LDAP_USER_UPDATED',
  'LDAP_USER_DELETED',
  'LDAP_USER_MEMBER_GROUP_REMOVED',
  'MEMBERSHIP_APPLICATION_SUBMITTED',
  'MEMBERSHIP_APPLICATION_CONFIRMED',
  'MEMBERSHIP_APPLICATION_ACCEPTED',
  'MEMBERSHIP_APPLICATION_REJECTED',
  'MEMBERSHIP_APPLICATION_CONFIRMATION_RESENT',
  'MEMBERSHIP_APPLICATION_DELETED',
  'DUNNING_MANUAL_RECORDED',
  'DUNNING_MANUAL_UPDATED',
  'DUNNING_MANUAL_DELETED',
  'DUNNING_SENT',
  'DUNNING_STATUS_CHANGED',
  'AUTH_FAILED',
  'ACCESS_DENIED',
  'PASSWORD_CHANGED',
  'SLACK_REFRESHED',
  'INSTRUCTION_CREATED',
  'INSTRUCTION_UPDATED',
  'INSTRUCTION_ASSIGNED',
  'INSTRUCTION_UNASSIGNED',
  'INSTRUCTION_SIGNED',
  'INSTRUCTION_CONFIRMED',
  'INSTRUCTION_REJECTED',
  'INSTRUCTION_PAPER_RECORDED',
  'INSTRUCTION_PAPER_UPDATED',
  'INSTRUCTION_PAPER_DELETED',
  'INSTRUCTION_RECORD_READ',
  'SEPA_RUN_CREATED',
  'SEPA_RUN_UPDATED',
  'SEPA_PRENOTIFICATIONS_SENT',
  'SEPA_RUN_EXPORTED',
  'SEPA_RUN_CANCELLED',
  'SEPA_ITEM_RETURNED',
  'SEPA_RETURN_UNDONE',
]

const { t, d } = useI18n()
const userStore = useUserStore()
const notify = useNotification()

const action = ref('')
const range = ref<[string, string] | null>(null)
const page = ref(1)
const items = ref<AuditLogEntry[]>([])
const total = ref(0)
const loading = ref(false)

const targetLabel = (row: AuditLogEntry): string =>
  row.targetType ? `${row.targetType} ${(row.targetIds ?? []).join(', ')}`.trim() : ''

async function load(): Promise<void> {
  loading.value = true
  try {
    const result = await useNuxtApp().$api<AuditLogPage>('/audit-log', {
      query: {
        action: action.value || undefined,
        // Whole days in the browser's time zone
        from: range.value ? new Date(`${range.value[0]}T00:00:00`).toISOString() : undefined,
        to: range.value ? new Date(`${range.value[1]}T23:59:59.999`).toISOString() : undefined,
        limit: PAGE_SIZE,
        offset: (page.value - 1) * PAGE_SIZE,
      },
    })
    items.value = result.items
    total.value = result.total
  } catch (err) {
    notify.error(t('auditLog.failed'), { data: err })
  } finally {
    loading.value = false
  }
}

watch([action, range], () => {
  // load() runs via the page watcher, unless the page is already 1
  if (page.value === 1) void load()
  else page.value = 1
})
watch(page, load)

onMounted(() => {
  if (userStore.isBoard) void load()
})
</script>
