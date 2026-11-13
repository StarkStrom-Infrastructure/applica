<template>
  <el-dialog
    v-model="visible"
    :title="t('members.importDialog.title')"
    class="w-full max-w-5xl m-4"
  >
    <div class="space-y-4">
      <!-- File Upload -->
      <div v-if="!parsedData.length">
        <div class="border-2 border-dashed border-surface-border rounded-lg p-8 text-center">
          <el-icon :size="36" class="text-text-secondary mb-4">
            <IconUpload />
          </el-icon>
          <p class="text-text-secondary mb-4">
            {{ t('members.importDialog.uploadPrompt') }}
          </p>
          <input
            ref="fileInput"
            type="file"
            accept=".csv"
            class="hidden"
            @change="handleFileSelect"
          >
          <el-button :icon="IconFile" @click="fileInput?.click()">
            {{ t('members.importDialog.selectFile') }}
          </el-button>
        </div>

        <!-- Expected Format -->
        <div class="mt-4 p-4 bg-blue-100 dark:bg-blue-900/20 border border-blue-300 dark:border-blue-800 rounded">
          <h4 class="font-semibold text-blue-900 dark:text-blue-300 mb-2">{{ t('members.importDialog.expectedFormat.title') }}</h4>
          <p class="text-sm text-blue-800 dark:text-blue-300">
            <strong>{{ t('members.importDialog.expectedFormat.required') }}</strong> firstName, lastName, membershipStartDate<br>
            <strong>{{ t('members.importDialog.expectedFormat.optional') }}</strong> membershipNumber, birthDate, faculty, studentId, street, houseNumber,
            postalCode, city, phoneLandline, phoneMobile, emailUniversity, emailPrivate,
            membershipType (regular/supporting), isHonoraryMember (true/false),
            membershipEndDate, applicationSignaturePlace, applicationSignatureDate,
            paymentMethod (direct_debit/transfer, empty = direct_debit), accountHolder, iban, bic, notes
          </p>
        </div>
      </div>

      <!-- Preview Table -->
      <div v-else>
        <div class="flex justify-between items-center mb-4">
          <div>
            <h3 class="font-semibold text-text-color">{{ t('members.importDialog.preview.title', { count: parsedData.length }) }}</h3>
            <p v-if="validationErrors.length" class="text-[--el-color-warning] text-sm">
              {{ t('members.importDialog.preview.skippedRows', { count: validationErrors.length }) }}
            </p>
          </div>
          <el-button plain :icon="IconTimes" @click="resetImport">
            {{ t('members.importDialog.chooseDifferentFile') }}
          </el-button>
        </div>

        <!-- Warnings -->
        <div v-if="validationErrors.length" class="mb-4 p-3 bg-orange-100 dark:bg-orange-900/20 border border-orange-400 dark:border-orange-800 rounded max-h-40 overflow-y-auto">
          <h4 class="font-semibold text-orange-900 dark:text-orange-300 mb-2">{{ t('members.importDialog.warnings.title') }}</h4>
          <ul class="text-sm text-orange-800 dark:text-orange-300 list-disc list-inside">
            <li v-for="(error, index) in validationErrors" :key="index">
              {{ t('members.importDialog.warnings.rowError', { row: error.row, message: error.message }) }}
            </li>
          </ul>
        </div>

        <!-- Data Table -->
        <el-table :data="pagedData" height="400" size="small" class="text-sm">
          <el-table-column prop="membershipNumber" :label="t('members.importDialog.table.columns.memberNumber')" min-width="100" />
          <el-table-column prop="firstName" :label="t('members.fields.firstName')" min-width="120" />
          <el-table-column prop="lastName" :label="t('members.fields.lastName')" min-width="120" />
          <el-table-column prop="emailUniversity" :label="t('members.importDialog.table.columns.emailUni')" min-width="200" />
          <el-table-column prop="emailPrivate" :label="t('members.fields.emailPrivate')" min-width="200" />
          <el-table-column prop="membershipType" :label="t('members.fields.membershipType')" min-width="100" />
          <el-table-column prop="membershipStartDate" :label="t('members.importDialog.table.columns.startDate')" min-width="120" />
          <el-table-column :label="t('members.importDialog.table.columns.honorary')" min-width="80">
            <template #default="{ row }">
              <el-icon v-if="row.isHonoraryMember" class="text-green-600">
                <IconCheck />
              </el-icon>
            </template>
          </el-table-column>
        </el-table>
        <el-pagination
          v-model:current-page="previewPage"
          class="mt-3 justify-center"
          layout="prev, pager, next"
          :page-size="previewPageSize"
          :total="parsedData.length"
        />
      </div>
    </div>

    <template #footer>
      <div class="flex justify-end gap-2">
        <el-button plain @click="visible = false">
          {{ t('common.actions.cancel') }}
        </el-button>
        <el-button
          v-if="parsedData.length"
          type="primary"
          :icon="IconCheck"
          :loading="loading"
          @click="importMembers"
        >
          {{ validationErrors.length ? t('members.importDialog.importButtonWithSkip', { count: parsedData.length, skipCount: validationErrors.length }) : t('members.importDialog.importButton') }}
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { useLogger } from '~/composables/useLogger'
import type { MemberCreate } from '~/types/member'
import { parsePaymentMethod } from '~/utils/paymentMethod'
// Explicit import needed: these are used as template tags (<IconUpload />)
// inside <el-icon>, which requires a local script binding to resolve as a
// component - Nuxt's utils/ auto-import only covers value-reference usages.
import { IconCheck, IconUpload } from '~/utils/icons'

const { t } = useI18n()
// Only the board imports bank details; for leaders those columns are ignored
const canImportBank = computed(() => useUserStore().isBoard)

type Props = {
  visible?: boolean
  loading?: boolean
}

type Emits = {
  (e: 'update:visible', value: boolean): void
  (e: 'import', data: MemberCreate[]): void
}

type ValidationError = {
  row: number
  message: string
}

const props = withDefaults(defineProps<Props>(), {
  visible: false,
  loading: false,
})
const emit = defineEmits<Emits>()

const visible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value),
})

const fileInput = ref<HTMLInputElement>()
const parsedData = ref<MemberCreate[]>([])
const validationErrors = ref<ValidationError[]>([])
const logger = useLogger('MemberImportDialog')

const previewPage = ref(1)
const previewPageSize = 10
const pagedData = computed(() => {
  const start = (previewPage.value - 1) * previewPageSize
  return parsedData.value.slice(start, start + previewPageSize)
})

function handleFileSelect(event: Event): void {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  if (!file) {
    logger.debug('No file selected')
    return
  }

  logger.debug(`File selected: ${file.name} (${file.size} bytes)`)

  const reader = new FileReader()
  reader.onload = (e): void => {
    const text = e.target?.result as string
    logger.debug(`File read successfully, length: ${text.length} bytes`)
    parseCSV(text)
  }
  reader.onerror = (e): void => {
    logger.error('Error reading file', e)
    validationErrors.value = [{ row: 0, message: t('members.importDialog.errors.readFailed') }]
  }
  reader.readAsText(file, 'UTF-8')
}

function parseCSV(text: string): void {
  const logger = useLogger('MemberImportDialog')
  logger.debug('Starting CSV parsing...')
  const lines = text.split('\n').filter(line => line.trim())
  logger.debug(`Found ${lines.length} lines in CSV`)
  
  if (lines.length < 2) {
    validationErrors.value = [{ row: 0, message: t('members.importDialog.errors.emptyFile') }]
    return
  }

  // Detect delimiter (comma or semicolon)
  const firstLine = lines[0] ?? ''
  const delimiter = firstLine.includes(';') ? ';' : ','
  logger.debug(`Using delimiter: '${delimiter}'`)

  // Parse header
  const header = firstLine.split(delimiter).map(h => h.trim().replace(/^"|"$/g, ''))
  logger.debug(`CSV Header: ${header.join(', ')}`)
  
  // Parse data
  const data: MemberCreate[] = []
  const errors: ValidationError[] = []

  for (let i = 1; i < lines.length; i++) {
    const values = parseCSVLine(lines[i] ?? '', delimiter)
    if (values.length !== header.length) {
      const previewData = values.slice(0, 3).join(', ')
      errors.push({ row: i + 1, message: t('members.importDialog.errors.columnMismatch', { expected: header.length, got: values.length, preview: previewData }) })
      continue
    }

    const row: any = {}
    header.forEach((key, index) => {
      const value = values[index]?.trim() ?? ''
      row[key] = value === '' ? null : value
    })

    // Validate required fields
    if (!row.firstName || !row.firstName.trim()) {
      const name = row.lastName ? `${row.lastName}` : 'unknown'
      errors.push({ row: i + 1, message: t('members.importDialog.errors.missingFirstName', { name }) })
      continue
    }
    if (!row.lastName || !row.lastName.trim()) {
      errors.push({ row: i + 1, message: t('members.importDialog.errors.missingLastName', { name: row.firstName }) })
      continue
    }
    if (!row.membershipStartDate || !row.membershipStartDate.trim()) {
      errors.push({ row: i + 1, message: t('members.importDialog.errors.missingStartDate', { name: `${row.firstName} ${row.lastName}` }) })
      continue
    }

    // Empty is direct debit, as for every file from before the column existed
    const paymentMethod = parsePaymentMethod(row.paymentMethod)
    if (!paymentMethod) {
      errors.push({ row: i + 1, message: t('members.importDialog.errors.invalidPaymentMethod', { name: `${row.firstName} ${row.lastName}`, value: row.paymentMethod }) })
      continue
    }

    // Type conversions
    const member: MemberCreate = {
      membershipNumber: row.membershipNumber || null,
      firstName: row.firstName,
      lastName: row.lastName,
      birthDate: formatDateForAPI(row.birthDate),
      faculty: row.faculty || null,
      studentId: row.studentId || null,
      street: row.street || null,
      houseNumber: row.houseNumber || null,
      postalCode: row.postalCode || null,
      city: row.city || null,
      phoneLandline: row.phoneLandline || null,
      phoneMobile: row.phoneMobile || null,
      emailUniversity: row.emailUniversity || null,
      emailPrivate: row.emailPrivate || null,
      membershipType: (row.membershipType || 'regular') as 'regular' | 'supporting' | 'honorary',
      isHonoraryMember: row.isHonoraryMember === 'true' || row.isHonoraryMember === '1',
      membershipStartDate: formatDateForAPI(row.membershipStartDate) ?? '',
      membershipEndDate: formatDateForAPI(row.membershipEndDate),
      applicationSignaturePlace: row.applicationSignaturePlace || null,
      applicationSignatureDate: formatDateForAPI(row.applicationSignatureDate),
      paymentMethod,
      // Paying by transfer keeps no bank details (the backend clears them too)
      accountHolder: paymentMethod === 'transfer' || !canImportBank.value ? null : row.accountHolder || null,
      iban: paymentMethod === 'transfer' || !canImportBank.value ? null : row.iban || null,
      bic: paymentMethod === 'transfer' || !canImportBank.value ? null : row.bic || null,
      notes: row.notes || null,
    }

    data.push(member)
  }

  parsedData.value = data
  validationErrors.value = errors
  
  logger.info(`Parsing complete: ${data.length} members imported, ${errors.length} errors found`)
  const [firstMember] = data
  if (firstMember) {
    logger.debug(`First member: ${firstMember.firstName} ${firstMember.lastName}`)
  }
}

function parseCSVLine(line: string, delimiter: string = ','): string[] {
  const result: string[] = []
  let current = ''
  let inQuotes = false

  for (let i = 0; i < line.length; i++) {
    const char = line[i]

    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          // RFC4180 escaped quote ("") inside a quoted field
          current += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        current += char
      }
    } else if (char === '"') {
      inQuotes = true
    } else if (char === delimiter) {
      result.push(current)
      current = ''
    } else {
      current += char
    }
  }

  result.push(current)
  return result
}

function formatDateForAPI(dateStr: string | null | undefined): string | null {
  if (!dateStr || !dateStr.trim()) return null
  
  dateStr = dateStr.trim()
  
  // Already in correct format (YYYY-MM-DD)
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return dateStr
  }
  
  // German format: DD.MM.YYYY
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(dateStr)) {
    const [day, month, year] = dateStr.split('.')
    return `${year}-${month}-${day}`
  }
  
  // Alternative German format: DD/MM/YYYY
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(dateStr)) {
    const [day, month, year] = dateStr.split('/')
    return `${year}-${month}-${day}`
  }
  
  // US format: MM/DD/YYYY
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(dateStr)) {
    const [rawMonth = '', rawDay = '', year = ''] = dateStr.split('/')
    const month = rawMonth.padStart(2, '0')
    const day = rawDay.padStart(2, '0')
    return `${year}-${month}-${day}`
  }
  
  // Unknown format - return null instead of passing it through
  logger.warn(`Unknown date format: "${dateStr}"`)
  return null
}

function resetImport(): void {
  parsedData.value = []
  validationErrors.value = []
  previewPage.value = 1
  if (fileInput.value) {
    fileInput.value.value = ''
  }
}

function importMembers(): void {
  emit('import', parsedData.value)
}
</script>
