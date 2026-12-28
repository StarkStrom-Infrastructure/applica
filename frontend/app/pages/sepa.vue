<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <div>
    <el-card class="m-4">
      <el-alert v-if="!userStore.isBoard" type="warning" :title="t('sepa.noAccess')" :closable="false" show-icon />
      <template v-else>
        <h1 class="text-xl font-bold m-0 pb-2">{{ t('sepa.title') }}</h1>
        <p v-if="settings" class="text-sm text-text-secondary mt-0">{{ t('sepa.hint', { days: settings.prenotificationDays }) }}</p>
        <el-alert v-if="settings && !settings.configured" type="warning" :title="t('sepa.notConfigured')" :closable="false" show-icon class="mb-4" />

        <h2 class="text-lg font-semibold">{{ t('sepa.create.title') }}</h2>
        <el-form :model="form" inline novalidate @submit.prevent="createRun">
          <el-form-item :label="t('sepa.create.collectionDate')">
            <el-date-picker v-model="form.collectionDate" type="date" value-format="YYYY-MM-DD" :disabled-date="disabledDate" />
          </el-form-item>
          <el-form-item :label="t('sepa.create.amount')">
            <el-input-number v-model="form.amountEuro" :min="0.01" :max="1000" :step="0.5" :precision="2" />
          </el-form-item>
          <el-form-item :label="t('sepa.create.remittance')">
            <el-input v-model="form.remittanceInfo" maxlength="140" class="w-80" />
          </el-form-item>
          <el-form-item>
            <el-button type="primary" native-type="submit" :loading="busy" :disabled="!settings?.configured || !form.collectionDate">
              {{ t('sepa.create.submit') }}
            </el-button>
          </el-form-item>
        </el-form>

        <el-alert v-for="r in nearbyRuns" :key="r.id" type="warning" :closable="false" show-icon class="mb-2" :title="t('sepa.nearby', { date: r.collectionDate })" />

        <h2 class="text-lg font-semibold">{{ t('sepa.runs.title') }}</h2>
        <el-table v-loading="loading" :data="runs" stripe highlight-current-row @row-click="openRow">
          <template #empty>{{ t('sepa.runs.empty') }}</template>
          <el-table-column :label="t('sepa.runs.columns.id')" width="70">
            <!-- The row click alone is out of reach for the keyboard -->
            <template #default="{ row }">
              <el-button link type="primary" :aria-label="t('sepa.detail.title', { id: row.id })" @click.stop="openRow(row as SepaRun)">{{ row.id }}</el-button>
            </template>
          </el-table-column>
          <el-table-column :label="t('sepa.runs.columns.collectionDate')" width="130">
            <template #default="{ row }">{{ row.collectionDate }}</template>
          </el-table-column>
          <el-table-column :label="t('sepa.runs.columns.status')" width="140">
            <template #default="{ row }">
              <el-tag :type="statusType(row.status)">{{ t(`sepa.status.${row.status}`) }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="itemCount" :label="t('sepa.runs.columns.items')" width="110" />
          <el-table-column :label="t('sepa.runs.columns.total')" width="130">
            <template #default="{ row }">{{ money(row.totalCents) }}</template>
          </el-table-column>
          <el-table-column prop="msgId" :label="t('sepa.runs.columns.msgId')" min-width="180" />
        </el-table>

        <template v-if="detail">
          <div class="flex flex-wrap items-center justify-between gap-2 pt-6 pb-2">
            <h2 class="text-lg font-semibold m-0">
              {{ t('sepa.detail.title', { id: detail.run.id }) }}
              <el-tag class="ml-2" :type="statusType(detail.run.status)">{{ t(`sepa.status.${detail.run.status}`) }}</el-tag>
            </h2>
            <div class="flex flex-wrap gap-2">
              <el-button v-if="canPrenotify" type="primary" :loading="busy || detail.run.prenotifying" @click="prenotify">
                {{ detail.run.prenotifying ? t('sepa.detail.prenotifyRunning') : t('sepa.detail.prenotify') }}
              </el-button>
              <el-button v-if="canDownload" type="success" :loading="busy" @click="download">{{ t('sepa.detail.download') }}</el-button>
              <el-button v-if="canCancel" type="danger" plain :loading="busy" @click="cancel">{{ t('sepa.detail.cancel') }}</el-button>
            </div>
          </div>

          <el-form v-if="editable" :model="edit" inline novalidate @submit.prevent="save">
            <el-form-item :label="t('sepa.create.collectionDate')">
              <el-date-picker v-model="edit.collectionDate" type="date" value-format="YYYY-MM-DD" :disabled-date="disabledDate" />
            </el-form-item>
            <el-form-item :label="t('sepa.create.amount')">
              <el-input-number v-model="edit.amountEuro" :min="0.01" :max="1000" :step="0.5" :precision="2" />
            </el-form-item>
            <el-form-item :label="t('sepa.create.remittance')">
              <el-input v-model="edit.remittanceInfo" maxlength="140" class="w-80" />
            </el-form-item>
            <el-form-item>
              <el-button native-type="submit" :loading="busy">{{ t('sepa.detail.save') }}</el-button>
            </el-form-item>
          </el-form>
          <p v-else class="text-sm text-text-secondary">
            {{ detail.run.collectionDate }} - {{ money(detail.run.totalCents) }} - {{ detail.run.remittanceInfo }}
          </p>
          <p v-if="detail.run.status === 'draft' && !editable" class="text-sm">{{ t('sepa.detail.locked') }}</p>
          <p v-if="detail.run.xmlSha256" class="text-sm text-text-secondary">
            {{ t('sepa.detail.downloadHint') }} {{ t('sepa.detail.checksum', { hash: detail.run.xmlSha256 }) }}
          </p>

          <p v-if="detail.run.status === 'exported'" class="text-sm">
            {{ t('sepa.returns.summary', { collected: money(detail.summary.collectedCents), returned: money(detail.summary.returnedCents), count: detail.summary.returnedCount, fees: money(detail.summary.returnFeeCents) }) }}
          </p>

          <h3 class="font-semibold">{{ t('sepa.items.title') }} ({{ liveItems.length }})</h3>
          <el-table :data="detail.items" stripe size="small" :row-class-name="itemRowClass">
            <el-table-column :label="t('sepa.items.columns.name')" min-width="180">
              <template #default="{ row }">
                {{ row.memberId === null ? t('sepa.items.deleted') : row.name }}
                <el-tag v-if="row.removedAt" size="small" type="info" class="ml-1">{{ t('sepa.items.removed') }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="membershipNumber" :label="t('sepa.items.columns.number')" width="120" />
            <el-table-column prop="mandateRef" :label="t('sepa.items.columns.mandate')" min-width="150" />
            <el-table-column prop="mandateSignedOn" :label="t('sepa.items.columns.mandateDate')" width="120" />
            <el-table-column :label="t('sepa.items.columns.amount')" width="100">
              <template #default="{ row }">{{ money(row.amountCents) }}</template>
            </el-table-column>
            <el-table-column :label="t('sepa.items.columns.prenotified')" width="190">
              <template #default="{ row }">
                <span v-if="row.prenotifiedAt">{{ d(new Date(row.prenotifiedAt), 'long') }}</span>
                <el-tag v-else-if="row.prenotificationError" type="danger" size="small">{{ t('sepa.items.failed') }}</el-tag>
                <span v-else class="text-text-secondary">{{ t('sepa.items.pending') }}</span>
              </template>
            </el-table-column>
            <el-table-column v-if="detail.run.status === 'exported'" :label="t('sepa.returns.column')" min-width="220">
              <template #default="{ row }">
                <template v-if="row.returnStatus === 'returned'">
                  <el-tag type="danger" size="small">{{ row.returnCode }}</el-tag>
                  <span class="ml-1 text-sm">{{ row.returnedOn }}<template v-if="row.returnFeeCents"> + {{ money(row.returnFeeCents) }}</template></span>
                  <el-button v-if="canUndo(row as SepaRunItem)" link type="warning" class="ml-2" @click="undoReturn(row as SepaRunItem)">{{ t('sepa.returns.undo') }}</el-button>
                </template>
                <el-button v-else-if="!row.removedAt && row.memberId !== null" link type="danger" @click="openReturn(row as SepaRunItem)">{{ t('sepa.returns.mark') }}</el-button>
              </template>
            </el-table-column>
            <el-table-column v-if="canRemove" width="120">
              <template #default="{ row }">
                <el-button v-if="!row.removedAt" link type="danger" @click="removeItem(row as SepaRunItem)">{{ t('sepa.detail.remove') }}</el-button>
              </template>
            </el-table-column>
          </el-table>

          <template v-if="detail.excluded.length > 0">
            <h3 class="font-semibold">{{ t('sepa.excluded.title') }} ({{ detail.excluded.length }})</h3>
            <p class="text-sm text-text-secondary mt-0">{{ t('sepa.excluded.hint') }}</p>
            <el-table :data="detail.excluded" stripe size="small">
              <el-table-column prop="name" :label="t('sepa.excluded.columns.name')" min-width="180" />
              <el-table-column prop="membershipNumber" :label="t('sepa.excluded.columns.number')" width="120" />
              <el-table-column :label="t('sepa.excluded.columns.reasons')" min-width="260">
                <template #default="{ row }">{{ reasonsText(row as SepaExcluded) }}</template>
              </el-table-column>
            </el-table>
          </template>
        </template>
      </template>
    </el-card>

    <el-dialog v-model="returnDialog" :title="t('sepa.returns.title')" width="460px" append-to-body>
      <p class="text-sm mt-0">{{ returnItem?.name }} - {{ returnItem ? money(returnItem.amountCents) : '' }}</p>
      <el-form label-position="top" @submit.prevent="submitReturn">
        <el-form-item :label="t('sepa.returns.code')">
          <el-select v-model="returnForm.code" class="w-full">
            <el-option v-for="c in SEPA_RETURN_CODES" :key="c" :value="c" :label="`${c} - ${t(`sepa.returns.codes.${c}`)}`" />
          </el-select>
          <small v-if="returnEffect" class="text-text-secondary">{{ t(`sepa.returns.effect.${returnEffect}`) }}</small>
        </el-form-item>
        <el-form-item :label="t('sepa.returns.date')">
          <el-date-picker v-model="returnForm.returnedOn" type="date" value-format="YYYY-MM-DD" :disabled-date="disabledReturnDate" />
        </el-form-item>
        <el-form-item :label="t('sepa.returns.fee')">
          <el-input-number v-model="returnForm.feeEuro" :min="0" :max="1000" :step="0.5" :precision="2" />
          <small class="text-text-secondary ml-2">{{ t('sepa.returns.feeHint') }}</small>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="returnDialog = false">{{ t('sepa.returns.close') }}</el-button>
        <el-button type="primary" :loading="busy" :disabled="!returnForm.code || !returnForm.returnedOn" @click="submitReturn">{{ t('sepa.returns.submit') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
/** The board's direct debit runs: draft, prenotify by email, download the pain.008 file. */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { SEPA_RETURN_CODES, type SepaExcluded, type SepaRun, type SepaRunDetail, type SepaRunItem, type SepaRunStatus, type SepaSettings } from '~/types/sepa'

definePageMeta({ middleware: 'authorized' })

const { t, d, locale } = useI18n()
const userStore = useUserStore()
const notify = useNotification()
const { confirm } = useConfirm()

const settings = ref<SepaSettings | null>(null)
const runs = ref<SepaRun[]>([])
const detail = ref<SepaRunDetail | null>(null)
const loading = ref(false)
const busy = ref(false)
const form = reactive({ collectionDate: '', amountEuro: 0, remittanceInfo: '' })
const edit = reactive({ collectionDate: '', amountEuro: 0, remittanceInfo: '' })

const money = (cents: number): string => new Intl.NumberFormat(locale.value, { style: 'currency', currency: 'EUR' }).format(cents / 100)
const STATUS_TYPES: Record<SepaRunStatus, 'info' | 'warning' | 'success' | 'danger'> = {
  draft: 'info',
  prenotified: 'warning',
  exported: 'success',
  cancelled: 'danger',
}
const statusType = (s: SepaRunStatus): 'info' | 'warning' | 'success' | 'danger' => STATUS_TYPES[s]

function api<T>(path: string, options: Record<string, unknown> = {}): Promise<T> {
  return useNuxtApp().$api<T>(path, options)
}

/** Greys out what the backend would refuse anyway: too early and weekends (holidays are checked there) */
const disabledDate = (date: Date): boolean => {
  const earliest = new Date()
  earliest.setHours(0, 0, 0, 0)
  earliest.setDate(earliest.getDate() + (settings.value?.prenotificationDays ?? 14))
  return date < earliest || date.getDay() === 0 || date.getDay() === 6
}

const reasonsText = (row: SepaExcluded): string => row.reasons.map((r) => t(`sepa.reasons.${r}`)).join(', ')

const liveItems = computed(() => detail.value?.items.filter((i) => !i.removedAt) ?? [])
const anyPrenotified = computed(() => liveItems.value.some((i) => i.prenotifiedAt))
const editable = computed(() => detail.value?.run.status === 'draft' && !anyPrenotified.value && !detail.value.run.prenotifying)
const canRemove = computed(() => (detail.value?.run.status === 'draft' || detail.value?.run.status === 'prenotified') && !detail.value.run.prenotifying)
const canPrenotify = computed(
  () => (detail.value?.run.status === 'draft' || detail.value?.run.status === 'prenotified') && liveItems.value.some((i) => !i.prenotifiedAt)
)
const canDownload = computed(() => detail.value?.run.status === 'prenotified' || detail.value?.run.status === 'exported')
const canCancel = computed(() => detail.value?.run.status === 'draft' || detail.value?.run.status === 'prenotified')
const itemRowClass = ({ row }: { row: SepaRunItem }): string => (row.removedAt ? 'opacity-50' : '')

/** Open runs within 30 days of the chosen date: the same member must not be debited twice */
const nearbyRuns = computed(() => {
  if (!form.collectionDate) return []
  const day = 86_400_000
  const chosen = Date.parse(form.collectionDate)
  return runs.value.filter((r) => r.status !== 'cancelled' && Math.abs(Date.parse(r.collectionDate) - chosen) <= 30 * day)
})

const RETURN_ERRORS = ['already_returned', 'item_removed', 'member_gone', 'not_exported', 'not_returned', 'undo_window_closed', 'case_noticed', 'return_date_future', 'return_date_before_collection']

type ApiError = { data?: { code?: string; error?: string; problems?: { itemId: number; memberId: number | null; code: string }[] } }
function fail(err: unknown): void {
  const data = (err as ApiError).data
  const code = data?.code
  if (data?.problems && detail.value) {
    const items = detail.value.items
    const list = data.problems
      .map((p) => `${items.find((i) => i.id === p.itemId)?.name || t('sepa.items.deleted')}: ${t(`sepa.problems.${p.code}`, p.code)}`)
      .join('; ')
    notify.error(t('sepa.detail.exportBlocked', { list }), { data: err })
    return
  }
  const known = ['invalid', 'not_target_business_day', 'too_early', 'duplicate_run', 'in_progress', 'in_other_run', ...RETURN_ERRORS].includes(code ?? '')
  notify.error(known ? t(`sepa.errors.${code}`, { days: settings.value?.prenotificationDays ?? 14 }) : t('sepa.notify.failed'), { data: err })
}

async function guarded(action: () => Promise<void>): Promise<void> {
  busy.value = true
  try {
    await action()
  } catch (err) {
    // A dismissed confirm dialog rejects with 'cancel'
    if (err !== 'cancel' && err !== 'close') fail(err)
  } finally {
    busy.value = false
  }
}

function show(next: SepaRunDetail): void {
  detail.value = next
  edit.collectionDate = next.run.collectionDate
  edit.amountEuro = (next.items[0]?.amountCents ?? 0) / 100
  edit.remittanceInfo = next.run.remittanceInfo
  runs.value = runs.value.map((r) => (r.id === next.run.id ? next.run : r))
}

async function loadRuns(): Promise<void> {
  loading.value = true
  try {
    runs.value = await api<SepaRun[]>('/sepa/runs')
  } catch (err) {
    notify.error(t('sepa.notify.loadFailed'), { data: err })
  } finally {
    loading.value = false
  }
}

const openRow = (row: SepaRun): Promise<void> => open(row.id)
const open = (id: number): Promise<void> =>
  guarded(async () => {
    const next = await api<SepaRunDetail>(`/sepa/runs/${id}`)
    show(next)
    // Sending that was started before this page was opened
    if (next.run.prenotifying) watchWorker(id)
  })

const createRun = (): Promise<void> =>
  guarded(async () => {
    const created = await api<SepaRunDetail>('/sepa/runs', {
      method: 'POST',
      body: { collectionDate: form.collectionDate, amountCents: Math.round(form.amountEuro * 100), remittanceInfo: form.remittanceInfo },
    })
    notify.success(t('sepa.notify.created'))
    await loadRuns()
    show(created)
  })

const save = (): Promise<void> =>
  guarded(async () => {
    if (!detail.value) return
    show(
      await api<SepaRunDetail>(`/sepa/runs/${detail.value.run.id}`, {
        method: 'PATCH',
        body: { collectionDate: edit.collectionDate, amountCents: Math.round(edit.amountEuro * 100), remittanceInfo: edit.remittanceInfo },
      })
    )
    notify.success(t('sepa.notify.saved'))
  })

const removeItem = (item: SepaRunItem): Promise<void> =>
  guarded(async () => {
    if (!detail.value) return
    await confirm(t('sepa.detail.removeConfirm', { name: item.name }), t('sepa.detail.remove'))
    show(await api<SepaRunDetail>(`/sepa/runs/${detail.value.run.id}/items/${item.id}`, { method: 'DELETE' }))
    notify.success(t('sepa.notify.removed'))
  })

const poller = createPoller(2000)

/** The worker runs in the background: poll the run until it is done */
function watchWorker(id: number): void {
  poller.schedule(async () => {
    try {
      const next = await api<SepaRunDetail>(`/sepa/runs/${id}`)
      if (detail.value?.run.id === id) show(next)
      if (next.run.prenotifying) {
        watchWorker(id)
        return
      }
      const failed = next.items.filter((i) => !i.removedAt && i.prenotificationError).length
      const sent = next.items.filter((i) => !i.removedAt && i.prenotifiedAt).length
      if (failed > 0) notify.warn(t('sepa.notify.prenotifyDoneFailed', { failed }))
      else notify.success(t('sepa.notify.prenotifyDone', { sent, total: sent }))
    } catch {
      // Reported by the API plugin; opening the run again resumes the poll
    }
  })
}

const prenotify = (): Promise<void> =>
  guarded(async () => {
    if (!detail.value) return
    const id = detail.value.run.id
    const count = liveItems.value.filter((i) => !i.prenotifiedAt).length
    await confirm(t('sepa.detail.prenotifyConfirm', { count }), t('sepa.detail.prenotify'))
    await api(`/sepa/runs/${id}/prenotifications`, { method: 'POST' })
    notify.success(t('sepa.notify.prenotifyStarted'))
    show(await api<SepaRunDetail>(`/sepa/runs/${id}`))
    watchWorker(id)
  })

const download = (): Promise<void> =>
  guarded(async () => {
    if (!detail.value) return
    // The first export fixes the file; a repeated download needs no question
    if (detail.value.run.status === 'prenotified') await confirm(t('sepa.detail.exportConfirm'), t('sepa.detail.download'), { type: 'warning' })
    const blob = await api<Blob>(`/sepa/runs/${detail.value.run.id}/export`, { method: 'POST', responseType: 'blob' })
    saveBlob(blob, `${detail.value.run.msgId}.xml`)
    show(await api<SepaRunDetail>(`/sepa/runs/${detail.value.run.id}`))
  })

const cancel = (): Promise<void> =>
  guarded(async () => {
    if (!detail.value) return
    await confirm(t('sepa.detail.cancelConfirm', { id: detail.value.run.id }), t('sepa.detail.cancel'), { type: 'warning' })
    show(await api<SepaRunDetail>(`/sepa/runs/${detail.value.run.id}/cancel`, { method: 'POST' }))
    notify.success(t('sepa.notify.cancelled'))
  })

// Return debits: the board enters what the bank reported; the backend opens the dunning case
const returnDialog = ref(false)
const returnItem = ref<SepaRunItem | null>(null)
const returnForm = reactive({ code: '', returnedOn: '', feeEuro: 0 })
const MANDATE_CODES = ['MD01', 'MD06']
const IBAN_CODES = ['AC01', 'AC04', 'AC06']
const returnEffect = computed(() => (MANDATE_CODES.includes(returnForm.code) ? 'mandate' : IBAN_CODES.includes(returnForm.code) ? 'iban' : ''))
const dayOf = (date: Date): string => date.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })
const disabledReturnDate = (date: Date): boolean => dayOf(date) > dayOf(new Date()) || dayOf(date) < (detail.value?.run.collectionDate ?? '')
/** Undo is possible for 7 days after entering (the backend also checks that no notice went out) */
const UNDO_DAYS = 7
const canUndo = (item: SepaRunItem): boolean =>
  !!item.returnedAt && dayOf(new Date(item.returnedAt)) >= dayOf(new Date(Date.now() - UNDO_DAYS * 86_400_000))

function openReturn(item: SepaRunItem): void {
  returnItem.value = item
  Object.assign(returnForm, { code: '', returnedOn: dayOf(new Date()), feeEuro: 0 })
  returnDialog.value = true
}

const submitReturn = (): Promise<void> =>
  guarded(async () => {
    if (!detail.value || !returnItem.value) return
    show(
      await api<SepaRunDetail>(`/sepa/runs/${detail.value.run.id}/items/${returnItem.value.id}/return`, {
        method: 'POST',
        body: { code: returnForm.code, returnedOn: returnForm.returnedOn, feeCents: Math.round(returnForm.feeEuro * 100) },
      })
    )
    returnDialog.value = false
    notify.success(t('sepa.returns.marked'))
  })

const undoReturn = (item: SepaRunItem): Promise<void> =>
  guarded(async () => {
    if (!detail.value) return
    await confirm(t('sepa.returns.undoConfirm', { name: item.name }), t('sepa.returns.undo'), { type: 'warning' })
    show(await api<SepaRunDetail>(`/sepa/runs/${detail.value.run.id}/items/${item.id}/return`, { method: 'DELETE' }))
    notify.success(t('sepa.returns.undone'))
  })

onBeforeUnmount(poller.dispose)

onMounted(async () => {
  if (!userStore.isBoard) return
  try {
    settings.value = await api<SepaSettings>('/sepa/settings')
    form.amountEuro = settings.value.defaultAmountCents / 100 || 1
    form.remittanceInfo = settings.value.defaultRemittance
  } catch (err) {
    notify.error(t('sepa.notify.loadFailed'), { data: err })
  }
  await loadRuns()
})

</script>
