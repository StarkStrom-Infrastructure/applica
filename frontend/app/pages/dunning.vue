<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <div>
    <LazyDunningNoticeDialog
      v-if="secondVisible"
      v-model:visible="secondVisible"
      :case-item="selected"
      @done="load"
    />

    <LazyDunningManualDialog
      v-if="manualVisible"
      :key="manualCase?.id ?? 'new'"
      v-model:visible="manualVisible"
      :case-item="manualCase"
      @done="load"
    />

    <el-card class="m-4">
      <el-alert v-if="!store.allowed" type="warning" :title="t('dunning.page.noAccess')" :closable="false" show-icon />
      <template v-else>
        <div class="flex flex-wrap items-center justify-between gap-2 pb-4">
          <h1 class="text-xl font-bold m-0">{{ t('dunning.page.title') }}</h1>
          <div class="flex items-center gap-2">
          <el-button plain @click="openManual(null)">{{ t('dunning.manual.title') }}</el-button>
          <el-select
            v-model="statusFilter"
            clearable
            class="w-48"
            :placeholder="t('dunning.page.allStatuses')"
            :aria-label="t('dunning.page.columns.status')"
          >
            <el-option v-for="s in STATUSES" :key="s" :label="t(`dunning.status.${s}`)" :value="s" />
          </el-select>
          </div>
        </div>
        <p class="text-sm text-text-secondary mt-0">{{ t('dunning.page.hint') }}</p>

        <el-table v-loading="store.loading" :data="store.cases" stripe>
          <template #empty>{{ t('dunning.page.empty') }}</template>
          <el-table-column :label="t('dunning.page.columns.member')" min-width="170">
            <template #default="{ row }">
              {{ row.firstName }} {{ row.lastName }}
              <el-tag v-if="row.membershipEndDate" size="small" type="info">{{ t('dunning.page.former') }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column :label="t('dunning.page.columns.semesters')" min-width="130">
            <template #default="{ row }">
              {{ row.semesters.join(', ') }}
              <el-tag v-if="row.origin === 'sepa_return'" size="small" type="warning">{{ t('dunning.page.sepaReturn') }}</el-tag>
              <el-tag v-if="isManual(row as DunningCase)" size="small" type="info">{{ t('dunning.page.manual') }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column :label="t('dunning.page.columns.amount')" width="100" align="right">
            <template #default="{ row }">{{ money(row.amountCents) }}</template>
          </el-table-column>
          <el-table-column :label="t('dunning.page.columns.first')" min-width="130">
            <template #default="{ row }">
              <span v-if="awaitsReturnNotice(row as DunningCase)" class="text-text-secondary">{{ t('dunning.page.returnNoticePending') }}</span>
              <template v-else>{{ sentLabel(row.firstSentAt, row.firstSentBy) }}</template>
            </template>
          </el-table-column>
          <el-table-column :label="t('dunning.page.columns.second')" min-width="130">
            <template #default="{ row }">{{ sentLabel(row.secondSentAt, row.secondSentBy) }}</template>
          </el-table-column>
          <el-table-column :label="t('dunning.page.columns.due')" width="110">
            <template #default="{ row }">
              <span :class="{ 'font-semibold text-[--el-color-danger]': isOverdue(row as DunningCase) }">{{ day(row.dueDate) }}</span>
            </template>
          </el-table-column>
          <el-table-column :label="t('dunning.page.columns.status')" width="120">
            <template #default="{ row }">
              <el-tag :type="STATUS_TAG[row.status as DunningStatus]">{{ t(`dunning.status.${row.status}`) }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column width="72" fixed="right" align="center">
            <template #default="{ row }">
              <el-dropdown trigger="click" @command="(cmd: CaseAction) => onAction(cmd, row as DunningCase)">
                <el-button :icon="IconMenu" :aria-label="t('dunning.page.columns.actions')" text />
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item v-if="awaitsReturnNotice(row as DunningCase)" command="returnNotice" :disabled="row.status !== 'open'">
                      {{ t('dunning.actions.returnNotice') }}
                    </el-dropdown-item>
                    <template v-else>
                      <el-dropdown-item v-if="hasPdf(row as DunningCase)" command="pdf">{{ t('dunning.actions.pdf') }}</el-dropdown-item>
                      <el-dropdown-item v-else disabled>{{ t('dunning.page.sentManually') }}</el-dropdown-item>
                      <el-dropdown-item command="second" :disabled="!canSendSecond(row as DunningCase)">
                        {{ t('dunning.actions.second') }}
                      </el-dropdown-item>
                    </template>
                    <template v-if="isManual(row as DunningCase) && !row.noticeSent">
                      <el-dropdown-item command="editManual" divided>{{ t('dunning.actions.editManual') }}</el-dropdown-item>
                      <el-dropdown-item command="deleteManual">{{ t('dunning.actions.deleteManual') }}</el-dropdown-item>
                    </template>
                    <el-dropdown-item v-if="row.status === 'open'" command="paid" divided>
                      {{ t('dunning.actions.paid') }}
                    </el-dropdown-item>
                    <el-dropdown-item v-if="row.status === 'open'" command="cancelled">
                      {{ t('dunning.actions.cancel') }}
                    </el-dropdown-item>
                    <el-dropdown-item v-else command="open" divided>{{ t('dunning.actions.reopen') }}</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </template>
          </el-table-column>
        </el-table>
      </template>
    </el-card>
  </div>
</template>

<script setup lang="ts">
/** The board's overview of dunning cases: who was reminded, when and by whom. */
import { onMounted, ref, watch } from 'vue'
import type { DunningCase, DunningStatus } from '~/types/dunning'

definePageMeta({ middleware: 'authorized' })

type CaseAction = 'pdf' | 'second' | 'returnNotice' | 'editManual' | 'deleteManual' | DunningStatus

const STATUSES: DunningStatus[] = ['open', 'paid', 'cancelled']
const STATUS_TAG: Record<DunningStatus, 'warning' | 'success' | 'info'> = {
  open: 'warning',
  paid: 'success',
  cancelled: 'info',
}

const { t, locale } = useI18n()
const store = useDunningStore()
const notify = useNotification()
const { confirm } = useConfirm()

const statusFilter = ref<DunningStatus | ''>('open')
const secondVisible = ref(false)
const selected = ref<DunningCase | null>(null)
const manualVisible = ref(false)
const manualCase = ref<DunningCase | null>(null)

// Due dates are calendar days (YYYY-MM-DD), sent dates are moments in time
const day = (value: string): string =>
  new Date(value).toLocaleDateString(locale.value, value.length === 10 ? { timeZone: 'UTC' } : undefined)
const money = (cents: number): string =>
  new Intl.NumberFormat(locale.value, { style: 'currency', currency: 'EUR' }).format(cents / 100)
const sentLabel = (at: string | null, by: string | null): string => (at ? `${day(at)} (${by})` : '-')
const isOverdue = (row: DunningCase): boolean => row.status === 'open' && row.dueDate < todayIso()
// A return case has no PDF and no second notice until the Rücklastschrift-Info went out (the backend refuses too)
const awaitsReturnNotice = (row: DunningCase): boolean => row.origin === 'sepa_return' && !row.noticeSent
const isManual = (row: DunningCase): boolean => row.origin === 'manual'
// A manual case has no PDF until Applica sent a notice for it
const hasPdf = (row: DunningCase): boolean => !isManual(row) || !!row.noticeSent
const canSendSecond = (row: DunningCase): boolean => row.stage === 1 && isOverdue(row)

async function load(): Promise<void> {
  try {
    await store.fetchCases(statusFilter.value || undefined)
  } catch (err) {
    notify.error(t('dunning.notify.failed'), { data: err })
  }
}

function openManual(row: DunningCase | null): void {
  manualCase.value = row
  manualVisible.value = true
}

async function onAction(action: CaseAction, row: DunningCase): Promise<void> {
  try {
    if (action === 'pdf') {
      openBlob(await store.casePdf(row.id))
    } else if (action === 'second' || action === 'returnNotice') {
      selected.value = row
      secondVisible.value = true
    } else if (action === 'editManual') {
      openManual(row)
    } else if (action === 'deleteManual') {
      try {
        await confirm(t('dunning.manual.deleteConfirm'), t('dunning.actions.deleteManual'), { type: 'warning' })
      } catch {
        return // dismissed
      }
      await store.deleteManual(row.id)
      await load()
    } else {
      await store.setStatus(row.id, action)
      await load()
    }
  } catch (err) {
    notify.error(t('dunning.notify.failed'), { data: err })
  }
}

watch(statusFilter, load)

onMounted(async () => {
  await store.fetchAccess()
  if (store.allowed) await load()
})
</script>
