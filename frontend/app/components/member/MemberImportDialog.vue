<template>
  <el-dialog
    v-model="visible"
    :title="t('members.importDialog.title')"
    class="w-full max-w-5xl m-4"
    :close-on-click-modal="false"
  >
    <div class="space-y-4">
      <!-- Step 1: template and file -->
      <div v-if="!result">
        <p class="text-sm text-text-secondary mb-3">
          {{ t('members.importDialog.intro') }}
        </p>
        <div class="border-2 border-dashed border-surface-border rounded-lg p-6 text-center">
          <el-icon :size="36" class="text-text-secondary mb-3">
            <IconUpload />
          </el-icon>
          <p class="text-text-secondary mb-4">
            {{ t('members.importDialog.uploadPrompt') }}
          </p>
          <input
            ref="fileInput"
            type="file"
            accept=".csv,text/csv"
            class="hidden"
            @change="handleFileSelect"
          >
          <div class="flex flex-wrap justify-center gap-2">
            <el-button :icon="IconDownload" @click="downloadTemplate">
              {{ t('members.importDialog.downloadTemplate') }}
            </el-button>
            <el-button type="primary" :icon="IconFile" :loading="checking" @click="fileInput?.click()">
              {{ t('members.importDialog.selectFile') }}
            </el-button>
          </div>
        </div>
        <p v-if="problem" class="mt-3 text-sm text-[--el-color-danger]" role="alert">
          {{ problem }}
        </p>
        <div class="mt-4 p-4 bg-blue-100 dark:bg-blue-900/20 border border-blue-300 dark:border-blue-800 rounded text-sm text-blue-800 dark:text-blue-300">
          <h4 class="font-semibold mb-1">{{ t('members.importDialog.expectedFormat.title') }}</h4>
          <p>{{ t('members.importDialog.expectedFormat.columns') }}</p>
          <p class="mt-1">{{ t('members.importDialog.expectedFormat.limits') }}</p>
        </div>
      </div>

      <!-- Step 2: dry run result -->
      <div v-else>
        <div class="flex flex-wrap justify-between items-start gap-2 mb-3">
          <div>
            <h3 class="font-semibold text-text-color">
              {{ t('members.importDialog.preview.title', { create: result.counts.create }) }}
            </h3>
            <p class="text-sm text-text-secondary">
              {{ t('members.importDialog.preview.summary', { duplicates: result.counts.skipDuplicate, errors: result.counts.error, total: result.counts.total }) }}
              <span v-if="result.counts.warning"> {{ t('members.importDialog.preview.warnings', { count: result.counts.warning }) }}</span>
            </p>
            <p class="text-sm text-text-secondary">{{ t('members.importDialog.preview.noAccounts') }}</p>
          </div>
          <div class="flex gap-2">
            <el-button v-if="result.counts.skipDuplicate + result.counts.error" plain :icon="IconDownload" @click="downloadErrors">
              {{ t('members.importDialog.downloadErrors') }}
            </el-button>
            <el-button plain :icon="IconTimes" @click="reset">
              {{ t('members.importDialog.chooseDifferentFile') }}
            </el-button>
          </div>
        </div>
        <p v-if="problem" class="mb-3 text-sm text-[--el-color-danger]" role="alert">{{ problem }}</p>

        <el-radio-group v-model="filter" size="small" class="mb-3">
          <el-radio-button value="all">{{ t('members.importDialog.filter.all') }}</el-radio-button>
          <el-radio-button value="create">{{ t('members.importDialog.status.create') }}</el-radio-button>
          <el-radio-button value="skip-duplicate">{{ t('members.importDialog.status.skip-duplicate') }}</el-radio-button>
          <el-radio-button value="error">{{ t('members.importDialog.status.error') }}</el-radio-button>
        </el-radio-group>

        <el-table :data="pagedRows" height="400" size="small" class="text-sm">
          <el-table-column prop="row" :label="t('members.importDialog.table.row')" width="70" />
          <el-table-column :label="t('members.importDialog.table.status')" width="130">
            <template #default="{ row }">
              <el-tag :type="statusTag(row.status)" size="small">{{ t(`members.importDialog.status.${row.status}`) }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column :label="t('members.importDialog.table.name')" min-width="160">
            <template #default="{ row }">{{ row.preview.firstName }} {{ row.preview.lastName }}</template>
          </el-table-column>
          <el-table-column :label="t('members.importDialog.table.email')" min-width="200">
            <template #default="{ row }">{{ row.preview.email }}</template>
          </el-table-column>
          <el-table-column :label="t('members.importDialog.table.startDate')" min-width="110">
            <template #default="{ row }">{{ row.preview.startDate }}</template>
          </el-table-column>
          <el-table-column :label="t('members.importDialog.table.problem')" min-width="260">
            <template #default="{ row }">
              <span v-if="row.duplicateOf">{{ duplicateText(row.duplicateOf) }}</span>
              <ul v-else-if="row.issues.length" class="list-disc list-inside">
                <li v-for="issue in row.issues" :key="issue.field + issue.code">{{ issueText(issue) }}</li>
              </ul>
              <span v-else-if="row.warnings.length" class="text-[--el-color-warning]">{{ t(`members.importDialog.reason.${row.warnings[0]}`) }}</span>
            </template>
          </el-table-column>
        </el-table>
        <el-pagination
          v-model:current-page="previewPage"
          class="mt-3 justify-center"
          layout="prev, pager, next"
          :page-size="previewPageSize"
          :total="filteredRows.length"
          :pager-count="5"
        />
      </div>
    </div>

    <template #footer>
      <div class="flex justify-end gap-2">
        <el-button plain @click="visible = false">
          {{ t('common.actions.cancel') }}
        </el-button>
        <el-button
          v-if="result"
          type="primary"
          :icon="IconCheck"
          :loading="committing"
          :disabled="result.counts.create === 0"
          @click="commit"
        >
          {{ t('members.importDialog.importButton', { count: result.counts.create }) }}
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { IconCheck, IconDownload, IconFile, IconTimes, IconUpload } from '~/utils/icons'
import { duplicateReasonKey, IMPORT_MAX_BYTES, type ImportCommitResult, type ImportDryRun, type ImportRowResult } from '~/utils/memberImport'

const { t } = useI18n()
const { $api } = useNuxtApp()

type Props = { visible?: boolean }
type Emits = {
  (e: 'update:visible', value: boolean): void
  (e: 'imported', result: ImportCommitResult): void
}

const props = withDefaults(defineProps<Props>(), { visible: false })
const emit = defineEmits<Emits>()

const visible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value),
})

const fileInput = ref<HTMLInputElement>()
const result = ref<ImportDryRun | null>(null)
const checking = ref(false)
const committing = ref(false)
const problem = ref('')

const filter = ref<'all' | ImportRowResult['status']>('all')
const previewPage = ref(1)
const previewPageSize = 10
const filteredRows = computed(() => (result.value?.rows ?? []).filter((r) => filter.value === 'all' || r.status === filter.value))
const pagedRows = computed(() => filteredRows.value.slice((previewPage.value - 1) * previewPageSize, previewPage.value * previewPageSize))
watch(filter, () => { previewPage.value = 1 })

const statusTag = (status: ImportRowResult['status']): 'success' | 'warning' | 'danger' =>
  status === 'create' ? 'success' : status === 'error' ? 'danger' : 'warning'

function duplicateText(d: NonNullable<ImportRowResult['duplicateOf']>): string {
  return t(`members.importDialog.duplicate.${duplicateReasonKey(d)}`, { row: d.row ?? 0 })
}

function issueText(issue: ImportRowResult['issues'][number]): string {
  const field = issue.field === 'row' ? '' : `${t(`members.fields.${issue.field}`)}: `
  return field + t(`members.importDialog.reason.${issue.code}`, issue.params ?? {})
}

/** The server's message when it sent one (file too large, unknown columns, expired token...) */
function messageOf(err: unknown, fallback: string): string {
  const data = (err as { data?: { message?: unknown } })?.data
  return typeof data?.message === 'string' ? data.message : fallback
}

function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

async function downloadTemplate(): Promise<void> {
  problem.value = ''
  try {
    save(await $api<Blob>('/members/import/template', { responseType: 'blob' }), 'mitglieder-vorlage.csv')
  } catch (err) {
    problem.value = messageOf(err, t('members.importDialog.errors.generic'))
  }
}

async function downloadErrors(): Promise<void> {
  if (!result.value) return
  try {
    const blob = await $api<Blob>('/members/import/errors', { method: 'POST', body: { token: result.value.token }, responseType: 'blob' })
    save(blob, 'mitglieder-import-fehler.csv')
  } catch (err) {
    problem.value = messageOf(err, t('members.importDialog.errors.generic'))
  }
}

async function handleFileSelect(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  problem.value = ''
  if (file.size > IMPORT_MAX_BYTES) {
    problem.value = t('members.importDialog.errors.tooLarge')
    input.value = ''
    return
  }
  checking.value = true
  try {
    const body = new FormData()
    body.set('file', file)
    result.value = await $api<ImportDryRun>('/members/import/dry-run', { method: 'POST', body })
    filter.value = 'all'
    previewPage.value = 1
  } catch (err) {
    problem.value = messageOf(err, t('members.importDialog.errors.generic'))
  } finally {
    checking.value = false
    input.value = ''
  }
}

async function commit(): Promise<void> {
  if (!result.value) return
  committing.value = true
  problem.value = ''
  try {
    const done = await $api<ImportCommitResult>('/members/import/commit', { method: 'POST', body: { token: result.value.token } })
    emit('imported', done)
  } catch (err) {
    problem.value = messageOf(err, t('members.importDialog.errors.generic'))
  } finally {
    committing.value = false
  }
}

function reset(): void {
  result.value = null
  problem.value = ''
}
</script>
