<template>
  <el-dialog
    v-model="visible"
    :title="t('members.sepaExportDialog.title')"
    class="w-full max-w-2xl m-4"
  >
    <div class="space-y-4">
      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('members.sepaExportDialog.vwZweckLabel') }}</label>
        <el-input
          v-model="form.vwZweck"
          :placeholder="t('members.sepaExportDialog.vwZweckPlaceholder')"
          class="w-full"
        />
        <small class="text-text-secondary">{{ t('members.sepaExportDialog.vwZweckHint') }}</small>
      </div>

      <div class="grid grid-cols-2 gap-4">
        <div>
          <label class="block text-sm font-semibold mb-2">{{ t('members.sepaExportDialog.betragLabel') }}</label>
          <el-input-number
            v-model="form.betrag"
            :min="0.01"
            :step="0.01"
            :precision="2"
            class="w-full"
          />
          <small class="text-text-secondary">{{ t('members.sepaExportDialog.betragHint') }}</small>
        </div>
      </div>

      <el-divider />

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('members.sepaExportDialog.cutoffLabel') }}</label>
        <el-date-picker
          v-model="form.folgelastschriftCutoff"
          format="DD.MM.YYYY"
          class="w-full"
        />
        <small class="text-text-secondary">
          {{ t('members.sepaExportDialog.cutoffHint') }}
        </small>
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('members.sepaExportDialog.terminatedLabel') }}</label>
        <el-date-picker
          v-model="form.terminatedUntil"
          format="DD.MM.YYYY"
          class="w-full"
        />
        <small class="text-text-secondary">
          {{ t('members.sepaExportDialog.terminatedHint') }}
        </small>
      </div>

      <el-divider />

      <div class="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded p-3">
        <div class="text-sm font-semibold text-blue-900 dark:text-blue-300 mb-2">{{ t('members.sepaExportDialog.exportInfo.title') }}</div>
        <ul class="text-sm text-blue-800 dark:text-blue-300 space-y-1">
          <li>✓ {{ t('members.sepaExportDialog.exportInfo.item1') }}</li>
          <li>✓ {{ t('members.sepaExportDialog.exportInfo.item2') }}</li>
          <li>✓ {{ t('members.sepaExportDialog.exportInfo.item3') }}</li>
          <li>✓ {{ t('members.sepaExportDialog.exportInfo.item4') }}</li>
        </ul>
      </div>

      <small v-if="errorMessage" class="text-[--el-color-danger]">{{ errorMessage }}</small>

      <el-alert
        v-if="invalidIbanMembers.length"
        type="warning"
        :title="t('members.sepaExportDialog.invalidIbans', invalidIbanMembers.length)"
        :closable="false"
        show-icon
      >
        <ul class="m-0 pl-4 text-sm">
          <li v-for="entry in invalidIbanMembers" :key="entry">{{ entry }}</li>
        </ul>
      </el-alert>
    </div>

    <template #footer>
      <el-button plain :icon="IconTimes" @click="visible = false">
        {{ t('common.actions.cancel') }}
      </el-button>
      <el-button type="primary" :icon="IconDownload" :loading="exporting" @click="handleExport">
        {{ t('members.sepaExportDialog.exportButton') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, reactive } from 'vue'
import * as XLSX from 'xlsx'
import type { Member } from '~/types/member'

const { t } = useI18n()
const { validateIbanFormat } = useFormValidation()

type Props = {
  visible?: boolean
  members?: Member[]
}

type Emits = {
  (e: 'update:visible', value: boolean): void
}

const props = withDefaults(defineProps<Props>(), {
  visible: false,
  members: () => [],
})

const emit = defineEmits<Emits>()

const exporting = ref(false)
const errorMessage = ref('')
/** Members left out of the export because their stored IBAN isn't usable */
const invalidIbanMembers = ref<string[]>([])

const form = reactive({
  vwZweck: '',
  betrag: 15.0,
  folgelastschriftCutoff: null as Date | null,
  terminatedUntil: null as Date | null,
})

const visible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value),
})

type BankDetails = { id: number; accountHolder: string | null; iban: string | null; bic: string | null }

/**
 * The member list only carries a masked IBAN. For the export we fetch the
 * readable bank details once - the backend writes that to the audit log.
 */
const fetchBankDetails = async (): Promise<Map<number, BankDetails>> => {
  const details = await useNuxtApp().$api<BankDetails[]>('/members/bank-details')
  return new Map(details.map((d) => [d.id, d]))
}

const handleExport = async (): Promise<void> => {
  errorMessage.value = ''
  invalidIbanMembers.value = []

  // Validation
  if (!form.vwZweck?.trim()) {
    errorMessage.value = t('members.sepaExportDialog.errors.vwZweckRequired')
    return
  }

  if (!form.betrag || form.betrag <= 0) {
    errorMessage.value = t('members.sepaExportDialog.errors.betragInvalid')
    return
  }

  if (!form.folgelastschriftCutoff) {
    errorMessage.value = t('members.sepaExportDialog.errors.cutoffRequired')
    return
  }

  // An unparsable date would make every comparison false and put everyone in
  // the wrong file, silently
  const isUsableDate = (value: unknown): boolean =>
    value instanceof Date && !Number.isNaN(value.getTime())

  if (!isUsableDate(form.folgelastschriftCutoff)) {
    errorMessage.value = t('members.sepaExportDialog.errors.cutoffInvalid')
    return
  }

  if (form.terminatedUntil && !isUsableDate(form.terminatedUntil)) {
    errorMessage.value = t('members.sepaExportDialog.errors.terminatedInvalid')
    return
  }

  exporting.value = true

  try {
    const bankDetails = await fetchBankDetails()
    // Work on copies that carry the readable bank details
    const membersWithBank = props.members.map((m) => ({
      ...m,
      iban: bankDetails.get(m.id)?.iban ?? null,
      bic: bankDetails.get(m.id)?.bic ?? null,
    }))

    // A stored IBAN can be wrong (legacy data, imports): a debit on it would
    // just bounce, so those members are left out and named
    const withBrokenIban = membersWithBank.filter(
      (m) => m.iban && !validateIbanFormat(m.iban).valid
    )
    invalidIbanMembers.value = withBrokenIban.map(
      (m) => `${m.membershipNumber ?? '?'} ${m.lastName}, ${m.firstName}`
    )

    // Filter and categorize members
    const validMembers = membersWithBank.filter(
      (m) =>
        m.iban &&
        validateIbanFormat(m.iban).valid &&
        m.bic &&
        (m.emailPrivate || m.emailUniversity) &&
        m.membershipNumber &&
        m.payment !== false
    )

    // Filter out non-paying honorary members
    const payingMembers = validMembers.filter((m) => {
      if (m.isHonoraryMember && m.payment === false) return false
      return true
    })

    // Filter by termination date - exclude terminated members BEFORE the cutoff date
    const activeOrTerminatedWithin = payingMembers.filter((m) => {
      if (!m.membershipEndDate) return true // Active members
      if (!form.terminatedUntil) return false // Exclude all terminated if no cutoff
      // Exclude members who terminated ON or BEFORE the cutoff
      return new Date(m.membershipEndDate) > form.terminatedUntil
    })

    // Split by folgelastschrift cutoff
    const erstlastschrift: Member[] = []
    const folgelastschrift: Member[] = []

    activeOrTerminatedWithin.forEach((member) => {
      if (new Date(member.membershipStartDate) <= form.folgelastschriftCutoff!) {
        folgelastschrift.push(member)
      } else {
        erstlastschrift.push(member)
      }
    })

    // Matches the column layout of the existing Ex-Sepa import template (see Folge.xlsx),
    // with 'abw. Kontoinh.' added for members whose account holder differs from their own name.
    const headers = [
      'Name',
      'Vorname',
      'abw. Kontoinh.',
      'Geburtsdatum',
      'IBAN',
      'BIC',
      'Mitgliedernummer',
      'Mand-ID',
      'VwZweck',
      'Betrag',
      'Email',
    ]

    type MemberWithBank = Member & { iban: string | null; bic: string | null }

    const generateSheet = (members: MemberWithBank[]): XLSX.WorkSheet => {
      const rows = members.map((m) => [
        sanitizeForSpreadsheet(m.lastName),
        sanitizeForSpreadsheet(m.firstName),
        sanitizeForSpreadsheet(m.accountHolder || ''),
        m.birthDate ? new Date(m.birthDate) : null,
        m.iban,
        m.bic,
        m.membershipNumber,
        `EXAMPLECLUB${m.membershipNumber}`,
        form.vwZweck,
        form.betrag,
        sanitizeForSpreadsheet(m.emailPrivate || m.emailUniversity),
      ])

      const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows], { cellDates: true })
      sheet['!cols'] = headers.map(() => ({ wch: 18 }))
      return sheet
    }

    const buildWorkbook = (members: MemberWithBank[], sheetName: string): XLSX.WorkBook => {
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, generateSheet(members), sheetName)
      return wb
    }

    const timestamp = new Date().toISOString().slice(0, 10)
    XLSX.writeFile(buildWorkbook(erstlastschrift, 'Erst'), `SEPA-Erstlastschrift-${timestamp}.xlsx`)

    // Small delay before second download
    await new Promise((resolve) => setTimeout(resolve, 200))
    XLSX.writeFile(buildWorkbook(folgelastschrift, 'Folge'), `SEPA-Folgelastschrift-${timestamp}.xlsx`)

    // Stays open when someone was left out, so the list above is read rather
    // than a silently shorter file being handed to the bank
    if (invalidIbanMembers.value.length === 0) {
      visible.value = false
    }
  } finally {
    exporting.value = false
  }
}
</script>
