<template>
  <div>
    <!-- Lazy + v-if: each dialog is its own chunk that only loads once the
         user actually opens it, instead of bloating this page's initial
         bundle with every dialog up front (members.vue was flagged by Vite
         for exceeding the 500kB chunk-size warning). -->
    <LazyMemberDetailDialog
      v-if="detailDialogVisible"
      v-model:visible="detailDialogVisible"
      :member="selectedMember"
    />

    <LazyMemberFormDialog
      v-if="editDialogVisible"
      v-model:visible="editDialogVisible"
      mode="edit"
      :member="selectedMember"
      :loading="savingMember"
      :server-issues="memberFormServerIssues"
      @save="saveMember"
    />

    <LazyMemberFormDialog
      v-if="createDialogVisible"
      v-model:visible="createDialogVisible"
      mode="create"
      :loading="savingMember"
      :server-issues="memberFormServerIssues"
      @save="createMember"
    />

    <LazyMemberImportDialog
      v-if="importDialogVisible"
      v-model:visible="importDialogVisible"
      :loading="store.loading"
      @import="handleImport"
    />

    <LazyMemberLinkLdapDialog
      v-if="linkLdapDialogVisible"
      v-model:visible="linkLdapDialogVisible"
      :member="selectedMember"
      @linked="handleLdapUserLinked"
    />

    <el-dialog
      v-model="createLdapUserDialogVisible"
      :title="t('members.page.ldapUserCreatedDialog.title')"
      class="w-full max-w-md m-4"
    >
      <div v-if="createdLdapUser" class="space-y-4">
        <i18n-t keypath="members.page.ldapUserCreatedDialog.message" tag="p" class="text-sm">
          <template #name>
            <strong>{{ createdLdapUser.memberName }}</strong>
          </template>
        </i18n-t>
        <div class="space-y-2">
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.page.ldapUserCreatedDialog.username') }}</label>
            <div class="flex gap-2">
              <el-input class="w-full" :model-value="createdLdapUser.uid" readonly />
              <el-button plain :icon="IconCopy" @click="copyToClipboard(createdLdapUser.uid)" />
            </div>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.page.ldapUserCreatedDialog.tempPassword') }}</label>
            <div class="flex gap-2">
              <el-input class="w-full" :model-value="createdLdapUser.password" readonly />
              <el-button plain :icon="IconCopy" @click="copyToClipboard(createdLdapUser.password)" />
            </div>
          </div>
        </div>
        <small class="text-text-secondary">
          {{ t('members.page.ldapUserCreatedDialog.hint') }}
        </small>
      </div>
      <template #footer>
        <el-button plain @click="createLdapUserDialogVisible = false">
          {{ t('common.actions.close') }}
        </el-button>
      </template>
    </el-dialog>

    <LazyMemberLinkLdapBulkDialog
      v-if="bulkLinkLdapDialogVisible"
      v-model:visible="bulkLinkLdapDialogVisible"
      @linked="handleBulkLdapLinked"
    />

    <LazyMemberSepaExportDialog
      v-if="sepaExportDialogVisible"
      v-model:visible="sepaExportDialogVisible"
      :members="sepaMembers"
    />

    <LazyDunningNoticeDialog
      v-if="dunningDialogVisible"
      v-model:visible="dunningDialogVisible"
      :members="currentSelectedMembers"
      @done="handleDunningDone"
    />

    <LazyMemberBulkActionDialog
      v-if="bulkDialogVisible"
      v-model:visible="bulkDialogVisible"
      :action="bulkAction"
      :members="currentSelectedMembers"
      :hidden-count="hiddenSelectedCount"
      :active-members-count="store.stats?.activeMembers ?? null"
      @done="handleBulkDone"
    />

    <el-dialog
      v-model="terminationDialogVisible"
      :title="t('members.page.terminationDialog.title')"
      class="w-full max-w-md m-4"
    >
      <div v-if="terminationMemberData" class="space-y-4">
        <i18n-t keypath="members.page.terminationDialog.message" tag="p" class="text-sm font-semibold">
          <template #name>
            <strong>{{ terminationMemberData.firstName }} {{ terminationMemberData.lastName }}</strong>
          </template>
        </i18n-t>
        <div>
          <label class="block text-sm font-semibold mb-2">{{ t('members.page.terminationDialog.dateLabel') }}</label>
          <el-date-picker v-model="terminationDate" format="YYYY-MM-DD" class="w-full" />
        </div>
      </div>
      <template #footer>
        <el-button plain @click="terminationDialogVisible = false">
          {{ t('common.actions.cancel') }}
        </el-button>
        <el-button type="danger" @click="confirmTermination">
          {{ t('members.page.terminationDialog.confirmButton') }}
        </el-button>
      </template>
    </el-dialog>

    <el-card class="m-4">
      <div class="flex flex-wrap items-center justify-between gap-2 pb-4">
        <div class="flex gap-2">
          <el-button type="primary" :icon="IconPlus" @click="openCreateDialog">
            {{ t('members.page.actions.newMember') }}
          </el-button>
          <el-button :icon="IconFileImport" @click="importDialogVisible = true">
            {{ t('members.page.actions.importCsv') }}
          </el-button>
          <el-button type="info" :icon="IconLink" @click="bulkLinkLdapDialogVisible = true">
            {{ t('members.page.actions.autoLinkLdap') }}
          </el-button>
          <el-button plain :icon="IconRefresh" :loading="store.loading" @click="refreshMembers">
            {{ t('members.page.actions.refresh') }}
          </el-button>
        </div>
        <div class="hidden md:flex gap-2">
          <el-button v-if="userStore.isBoard" type="warning" :icon="IconDownload" @click="openSepaExport">
            {{ t('members.page.actions.sepaExport') }}
          </el-button>
          <el-dropdown trigger="click" @command="(cmd: 'plain' | 'bank') => exportMembersCsv(cmd === 'bank')">
            <el-button :icon="IconUpload">
              {{ t('members.page.actions.export') }}
            </el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="plain">{{ t('members.page.actions.exportPlain') }}</el-dropdown-item>
                <el-dropdown-item v-if="userStore.isBoard" command="bank" :icon="IconExclamationTriangle" divided>
                  {{ t('members.page.actions.exportWithBankDetails') }}
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 pb-4">
        <h1 class="flex items-center gap-2 text-xl font-bold m-0">
          <span class="flex items-center justify-center w-8 h-8 rounded-lg bg-brand text-brand-text">
            <i class="i-mdi-account-group text-lg" />
          </span>
          {{ t('members.page.title') }}
        </h1>
        <div class="flex gap-2">
          <el-select v-model="membershipTypeFilter" :placeholder="t('members.page.filter.allTypesPlaceholder')" class="w-40" clearable>
            <el-option
              v-for="option in membershipTypeOptions"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <el-select v-model="activeFilter" :placeholder="t('members.page.filter.activeOptions.all')" class="w-40" @change="applyActiveFilter">
            <el-option
              v-for="option in activeFilterOptions"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <el-select v-model="publicationFilter" class="w-48" :aria-label="t('members.fields.publicationConsent')">
            <el-option value="all" :label="t('members.page.filter.publicationAll')" />
            <el-option value="yes" :label="t('members.page.filter.publicationYes')" />
            <el-option value="no" :label="t('members.page.filter.publicationNo')" />
          </el-select>
          <el-input v-model="globalSearch" :prefix-icon="IconSearch" :placeholder="t('members.page.filter.searchPlaceholder')" class="w-56" />
        </div>
      </div>

      <div
        v-if="selectedMembers.length > 0"
        class="flex flex-wrap items-center gap-2 mb-3 px-3 py-2 rounded-md bg-[--el-color-primary-light-9] border border-solid border-[--el-color-primary-light-7]"
        role="region"
        :aria-label="t('members.page.bulk.selected', selectedMembers.length)"
      >
        <span class="text-sm font-semibold text-text-color mr-auto">
          {{ t('members.page.bulk.selected', selectedMembers.length) }}
        </span>
        <el-button v-if="dunningStore.allowed" type="warning" plain @click="dunningDialogVisible = true">
          {{ t('dunning.bulkAction') }}
        </el-button>
        <el-button type="warning" plain :icon="IconBan" @click="openBulkDialog('terminate')">
          {{ t('members.page.bulk.terminate') }}
        </el-button>
        <el-button type="danger" plain :icon="IconTrash" @click="openBulkDialog('delete')">
          {{ t('members.page.bulk.delete') }}
        </el-button>
        <el-button text :icon="IconTimes" @click="clearSelection">
          {{ t('members.page.bulk.clearSelection') }}
        </el-button>
      </div>

      <el-table
        ref="tableRef"
        v-loading="store.loading"
        :data="pagedMembers"
        row-key="id"
        :default-sort="sortState.order ? { prop: sortState.prop, order: sortState.order } : undefined"
        @selection-change="(rows: Member[]) => (selectedMembers = rows)"
        @sort-change="onSortChange"
      >
        <template #empty>{{ t('members.page.table.empty') }}</template>

        <el-table-column type="selection" reserve-selection width="48" />
        <el-table-column prop="membershipNumber" :label="t('members.page.table.columns.membershipNumber')" sortable="custom" min-width="110" />
        <el-table-column prop="lastName" :label="t('members.fields.lastName')" sortable="custom" min-width="120" />
        <el-table-column prop="firstName" :label="t('members.fields.firstName')" sortable="custom" min-width="120" />
        <el-table-column prop="emailPrivate" :label="t('members.page.table.columns.email')" sortable="custom" min-width="200">
          <template #default="{ row }">
            {{ row.emailPrivate || row.emailUniversity || '-' }}
          </template>
        </el-table-column>
        <el-table-column prop="membershipType" :label="t('members.fields.membershipType')" sortable="custom" min-width="110">
          <template #default="{ row }">
            <el-tag :type="getMembershipTypeSeverity(row.membershipType)">
              {{ getMembershipTypeLabel(row.membershipType, t) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="membershipStartDate" :label="t('members.page.table.columns.start')" sortable="custom" min-width="110">
          <template #default="{ row }">
            {{ formatDate(row.membershipStartDate) }}
          </template>
        </el-table-column>
        <el-table-column prop="membershipEndDate" :label="t('members.page.table.columns.status')" sortable="custom" min-width="130">
          <template #default="{ row }">
            <el-tag v-if="!hasEnded(row.membershipEndDate)" type="success">{{ t('members.page.table.status.active') }}</el-tag>
            <el-tag v-else type="danger">{{ t('members.page.table.status.ended', { date: formatDate(row.membershipEndDate) }) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="t('members.fields.publicationConsent')" min-width="130">
          <template #default="{ row }">
            <el-tag v-if="row.publicationConsentAt" type="success">{{ t('common.yes') }}</el-tag>
            <el-tag v-else type="info">{{ t('common.no') }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="dunningStore.allowed" :label="t('dunning.memberColumn')" min-width="170">
          <template #default="{ row }">
            <el-tag v-if="dunningStore.openByMember.get(row.id)" type="warning">
              {{ t('dunning.memberTag', {
                stage: dunningStore.openByMember.get(row.id)?.stage,
                date: formatDate(dunningStore.openByMember.get(row.id)?.dueDate ?? null),
              }) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column width="72" fixed="right" align="center">
          <template #default="{ row }">
            <el-dropdown trigger="click" @command="(cmd: MemberAction) => onMemberAction(cmd, row as Member)">
              <el-button
                :icon="IconMenu"
                :loading="creatingLdapUserId === row.id"
                :aria-label="t('members.page.table.columns.actions')"
                text
              />
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="view" :icon="IconEye">
                    {{ t('members.page.tooltips.view') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="edit" :icon="IconPenToSquare">
                    {{ t('members.page.tooltips.edit') }}
                  </el-dropdown-item>
                  <el-dropdown-item v-if="!hasEnded(row.membershipEndDate)" command="terminate" :icon="IconBan" divided>
                    {{ t('members.page.tooltips.terminate') }}
                  </el-dropdown-item>
                  <el-dropdown-item v-else command="downloadTermination" :icon="IconFilePdf" divided>
                    {{ t('members.page.tooltips.downloadTermination') }}
                  </el-dropdown-item>
                  <el-dropdown-item v-if="!row.ldapUid" command="createLdapUser" :icon="IconUserPlus" divided>
                    {{ t('members.page.tooltips.createLdapUser') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="linkLdap" :icon="IconLink" :divided="!!row.ldapUid">
                    {{ getLdapLinkTooltip(row as Member) }}
                  </el-dropdown-item>
                  <el-dropdown-item v-if="row.ldapUid" command="unlinkLdap" :icon="IconHistory">
                    {{ t('members.page.tooltips.unlinkLdapUser') }}
                  </el-dropdown-item>
                  <el-dropdown-item command="delete" :icon="IconTrash" class="danger-item" divided>
                    {{ t('members.page.tooltips.deleteMember') }}
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination
        v-model:current-page="currentPage"
        v-model:page-size="pageSize"
        class="mt-3 justify-center"
        layout="prev, pager, next, sizes, total"
        :page-sizes="[15, 25, 50, 100]"
        :total="sortedMembers.length"
      />
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useLogger } from '~/composables/useLogger'
import { useMembersStore } from '~/stores/useMembersStore'
import type { TableInstance } from 'element-plus'
import type { Member, MemberCreate, MemberFilter, MemberUpdate } from '~/types/member'
import type { BulkAction } from '~/components/member/MemberBulkActionDialog.vue'
import { hasEnded } from '~/utils/membershipDates'
import { mapServerValidationErrors, type MemberFieldIssue, type MemberFormMode } from '~/utils/memberValidation'

definePageMeta({
  middleware: 'authorized',
})

// High enough to fetch the whole membership list in one request (no pagination UI yet)
const FETCH_ALL_MEMBERS_LIMIT = 5000

const { t, locale } = useI18n()
const store = useMembersStore()
const userStore = useUserStore()
const notify = useNotification()
const { confirm } = useConfirm()
const logger = useLogger('MembersPage')
const { $api } = useNuxtApp()

const tableRef = ref<TableInstance>()
const selectedMembers = ref<Member[]>([])
const bulkDialogVisible = ref(false)
const bulkAction = ref<BulkAction>('terminate')
const activeFilter = ref<string>('all')

// Dialog state
const createDialogVisible = ref(false)
const detailDialogVisible = ref(false)
const editDialogVisible = ref(false)
const importDialogVisible = ref(false)
const linkLdapDialogVisible = ref(false)
const bulkLinkLdapDialogVisible = ref(false)
const sepaExportDialogVisible = ref(false)
// Own, unfiltered set: the table filters must not decide who is debited
const sepaMembers = ref<Member[]>([])
const openSepaExport = async (): Promise<void> => {
  try {
    sepaMembers.value = await $api<Member[]>('/members', { query: { limit: String(FETCH_ALL_MEMBERS_LIMIT) } })
    sepaExportDialogVisible.value = true
  } catch (err) {
    logger.error('Failed to load members for the SEPA export', err)
    notify.error(t('members.page.notify.exportFailed'))
  }
}
const selectedMember = ref<Member | null>(null)
// The member form stays open while saving; what the backend refuses goes
// back onto its fields
const savingMember = ref(false)
const memberFormServerIssues = ref<MemberFieldIssue[] | null>(null)
const createLdapUserDialogVisible = ref(false)
const createdLdapUser = ref<{ memberName: string; uid: string; password: string } | null>(null)
const creatingLdapUserId = ref<number | null>(null)

const membershipTypeOptions = computed(() => [
  { label: t('members.form.membershipType.options.regular'), value: 'regular' },
  { label: t('members.form.membershipType.options.supporting'), value: 'supporting' },
])
const activeFilterOptions = computed(() => [
  { label: t('members.page.filter.activeOptions.all'), value: 'all' },
  { label: t('members.page.filter.activeOptions.active'), value: 'active' },
  { label: t('members.page.filter.activeOptions.terminated'), value: 'terminated' },
])

const membershipTypeFilter = ref('')
/** Consent to publish photos and name; filtered in the browser like the type */
const publicationFilter = ref<'all' | 'yes' | 'no'>('all')
const globalSearch = ref('')
const currentPage = ref(1)
const pageSize = ref(50)
const sortState = ref<{ prop: string; order: 'ascending' | 'descending' | null }>({
  prop: 'membershipNumber',
  order: 'descending',
})

const filteredMembers = computed(() => {
  let members = store.members

  if (membershipTypeFilter.value) {
    members = members.filter((m) => m.membershipType === membershipTypeFilter.value)
  }

  if (publicationFilter.value !== 'all') {
    members = members.filter((m) => Boolean(m.publicationConsentAt) === (publicationFilter.value === 'yes'))
  }

  const term = globalSearch.value.trim().toLowerCase()
  if (term) {
    members = members.filter((m) =>
      [m.membershipNumber, m.firstName, m.lastName, m.emailPrivate, m.emailUniversity]
        .some((field) => (field || '').toLowerCase().includes(term))
    )
  }

  return members
})

const sortedMembers = computed(() => {
  const { prop, order } = sortState.value
  if (!prop || !order) return filteredMembers.value

  const key = prop as keyof Member
  const dir = order === 'ascending' ? 1 : -1
  return [...filteredMembers.value].sort((a, b) =>
    String(a[key] ?? '').localeCompare(String(b[key] ?? ''), undefined, { numeric: true }) * dir
  )
})

const pagedMembers = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value
  return sortedMembers.value.slice(start, start + pageSize.value)
})

// reserve-selection keeps rows selected across pages and filters, holding on
// to the row objects from when they were ticked - prefer the freshly loaded
// version so e.g. an end date set in the meantime is taken into account
const dunningStore = useDunningStore()
const dunningDialogVisible = ref(false)

const currentSelectedMembers = computed(() => {
  const byId = new Map(store.members.map((m) => [m.id, m]))
  return selectedMembers.value.map((m) => byId.get(m.id) ?? m)
})

const hiddenSelectedCount = computed(() => {
  const visibleIds = new Set(pagedMembers.value.map((m) => m.id))
  return selectedMembers.value.filter((m) => !visibleIds.has(m.id)).length
})

function openBulkDialog(action: BulkAction): void {
  bulkAction.value = action
  bulkDialogVisible.value = true
}

function clearSelection(): void {
  tableRef.value?.clearSelection()
}

async function handleDunningDone(): Promise<void> {
  clearSelection()
  await dunningStore.fetchOpenCases()
}

async function handleBulkDone(): Promise<void> {
  clearSelection()
  await refreshMembers()
  await store.fetchStats()
}

function onSortChange({ prop, order }: { prop: string | null; order: 'ascending' | 'descending' | null }): void {
  sortState.value = { prop: prop ?? '', order }
}

watch([membershipTypeFilter, publicationFilter, globalSearch, activeFilter], () => {
  currentPage.value = 1
})

onMounted(async () => {
  dunningStore
    .fetchAccess()
    .then(() => (dunningStore.allowed ? dunningStore.fetchOpenCases() : undefined))
    .catch((err) => logger.error('Failed to fetch open dunning cases', err))
  await refreshMembers()
  await store.fetchStats()
})

// Always re-applies the active/terminated filter, so reloading after an
// action doesn't silently show all members while the dropdown says otherwise
const refreshMembers = async (): Promise<void> => {
  const filter: MemberFilter = { limit: FETCH_ALL_MEMBERS_LIMIT }
  if (activeFilter.value === 'active') filter.isActive = true
  if (activeFilter.value === 'terminated') filter.isActive = false
  await store.fetchMembers(filter)
}

const exportMembersCsv = async (withBankDetails = false): Promise<void> => {
  const headers = [
    { key: 'id', label: t('members.page.csv.id') },
    { key: 'membershipNumber', label: t('members.fields.membershipNumber') },
    { key: 'firstName', label: t('members.fields.firstName') },
    { key: 'lastName', label: t('members.fields.lastName') },
    { key: 'birthDate', label: t('members.fields.birthDate') },
    { key: 'faculty', label: t('members.fields.faculty') },
    { key: 'studentId', label: t('members.fields.studentId') },
    { key: 'street', label: t('members.fields.street') },
    { key: 'houseNumber', label: t('members.fields.houseNumber') },
    { key: 'postalCode', label: t('members.fields.postalCode') },
    { key: 'city', label: t('members.fields.city') },
    { key: 'phoneLandline', label: t('members.page.csv.phoneLandline') },
    { key: 'phoneMobile', label: t('members.page.csv.phoneMobile') },
    { key: 'emailUniversity', label: t('members.page.csv.emailUniversity') },
    { key: 'emailPrivate', label: t('members.page.csv.emailPrivate') },
    { key: 'membershipType', label: t('members.page.csv.membershipType') },
    { key: 'isHonoraryMember', label: t('members.fields.isHonoraryMember') },
    { key: 'membershipStartDate', label: t('members.page.csv.membershipStartDate') },
    { key: 'membershipEndDate', label: t('members.page.csv.membershipEndDate') },
    { key: 'applicationSignaturePlace', label: t('members.page.csv.applicationSignaturePlace') },
    { key: 'applicationSignatureDate', label: t('members.page.csv.applicationSignatureDate') },
    { key: 'courseId', label: t('members.page.csv.courseId') },
    { key: 'degree', label: t('members.fields.degree') },
    { key: 'semester', label: t('members.fields.semester') },
    { key: 'messaged', label: t('members.fields.messaged') },
    { key: 'talkedTo', label: t('members.fields.talkedTo') },
    { key: 'briefedAboutClub', label: t('members.fields.briefedAboutClub') },
    { key: 'briefedAboutSecurity', label: t('members.fields.briefedAboutSecurity') },
    { key: 'publicationConsentAt', label: t('members.fields.publicationConsent') },
    { key: 'paymentMethod', label: t('members.fields.paymentMethod') },
    { key: 'accountHolder', label: t('members.fields.accountHolder') },
    { key: 'ibanMasked', label: t('members.fields.iban') },
    { key: 'bic', label: t('members.fields.bic') },
    { key: 'ldapUid', label: t('members.page.csv.ldapUid') },
    { key: 'notes', label: t('members.fields.notes') },
    { key: 'createdAt', label: t('members.page.csv.createdAt') },
    { key: 'updatedAt', label: t('members.page.csv.updatedAt') },
  ]

  const escapeCsv = (value: unknown): string => {
    const str = sanitizeForSpreadsheet(value)
    if (/[",\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`
    }
    return str
  }

  try {
    let allMembers: Member[] = await $api('/members', { query: { limit: String(FETCH_ALL_MEMBERS_LIMIT) } })

    if (withBankDetails) {
      // The readable IBANs only come from this endpoint, and only
      // deliberately - the backend writes every call to the audit log
      type BankDetails = { id: number; iban: string | null; bic: string | null }
      const details = await $api<BankDetails[]>('/members/bank-details')
      const byId = new Map(details.map((d) => [d.id, d]))
      allMembers = allMembers.map((m) => ({ ...m, ibanMasked: byId.get(m.id)?.iban ?? null, bic: byId.get(m.id)?.bic ?? null }))
    }
    const rows = allMembers.map((member) =>
      headers
        .map((h) => {
          const value = (member as any)[h.key]
          if (typeof value === 'boolean') return escapeCsv(value ? 'true' : 'false')
          return escapeCsv(value)
        })
        .join(',')
    )

    const csv = [headers.map((h) => escapeCsv(h.label)).join(','), ...rows].join('\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    const suffix = withBankDetails ? '-mit-bankdaten' : ''
    link.setAttribute('download', `members-${new Date().toISOString().slice(0, 10)}${suffix}.csv`)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  } catch (err: any) {
    notify.error(err?.message || t('members.page.notify.exportFailed'))
  }
}

const applyActiveFilter = async (): Promise<void> => {
  await refreshMembers()
}


function formatDate(date: string | null): string {
  if (!date) return '-'
  return new Date(date).toLocaleDateString(locale.value)
}

const formatApiError = (err: any): string => {
  // Handle structured errors array from backend
  if (err?.data?.errors && Array.isArray(err.data.errors)) {
    const messages = err.data.errors
      .map((e: any) => `${e.path}: ${e.message}`)
      .join('\n')
    if (messages) return messages
  }

  // Handle simple message
  if (err?.data?.message && typeof err.data.message === 'string') {
    const msg = err.data.message.trim()
    // If it looks like JSON, try to parse it
    if ((msg.startsWith('[') && msg.endsWith(']')) || (msg.startsWith('{') && msg.endsWith('}'))) {
      try {
        const parsed = JSON.parse(msg)
        if (Array.isArray(parsed)) {
          const messages = parsed
            .map((issue) => {
              const path = Array.isArray(issue?.path) ? issue.path.join('.') : undefined
              const message = issue?.message || 'Invalid value'
              return path ? `${path}: ${message}` : message
            })
            .filter(Boolean)
          if (messages.length > 0) return messages.join('\n')
        }
        if (parsed?.message && typeof parsed.message === 'string') {
          return parsed.message
        }
      } catch {
        return msg
      }
    }
    return msg
  }

  if (err?.message && typeof err.message === 'string') {
    return err.message
  }

  return t('members.page.notify.unexpectedError')
}

/**
 * A 400 from the backend is shown at the fields it is about; whatever the
 * form can't place (or any other error) still becomes a notification
 */
const handleMemberSaveError = (err: any, mode: MemberFormMode): void => {
  const status = err?.statusCode ?? err?.response?.status
  if (status === 400) {
    const { issues, unmatched } = mapServerValidationErrors(err?.data, mode)
    if (issues.length > 0) {
      memberFormServerIssues.value = issues
      if (unmatched.length > 0) {
        notify.error(unmatched.join('\n'))
      }
      return
    }
  }
  notify.error(formatApiError(err))
}

const openCreateDialog = (): void => {
  memberFormServerIssues.value = null
  createDialogVisible.value = true
}

const viewMember = (member: Member): void => {
  selectedMember.value = member
  detailDialogVisible.value = true
}

const editMember = (member: Member): void => {
  memberFormServerIssues.value = null
  selectedMember.value = member
  editDialogVisible.value = true
}

type MemberAction =
  | 'view'
  | 'edit'
  | 'terminate'
  | 'downloadTermination'
  | 'createLdapUser'
  | 'linkLdap'
  | 'unlinkLdap'
  | 'delete'

const memberActionHandlers: Record<MemberAction, (member: Member) => unknown> = {
  view: viewMember,
  edit: editMember,
  terminate: (member) => terminateMember(member),
  downloadTermination: (member) => downloadTerminationPdf(member),
  createLdapUser: (member) => confirmCreateLdapUser(member),
  linkLdap: (member) => openLinkLdapDialog(member),
  unlinkLdap: (member) => confirmUnlinkLdap(member),
  delete: (member) => confirmDeleteMember(member),
}

const onMemberAction = (action: MemberAction, member: Member): void => {
  memberActionHandlers[action](member)
}

const createMember = async (data: MemberCreate | MemberUpdate): Promise<void> => {
  savingMember.value = true
  memberFormServerIssues.value = null
  try {
    const createdMember = await store.createMember(data as MemberCreate)
    const message = createdMember.membershipNumber
      ? t('members.page.notify.memberCreatedWithNumber', { number: createdMember.membershipNumber })
      : t('members.page.notify.memberCreated')
    notify.success(message, {
      title: t('members.page.notify.memberCreatedTitle'),
      life: 5000,
      data: {
        memberId: createdMember.id,
        membershipNumber: createdMember.membershipNumber,
      },
    })
    createDialogVisible.value = false
    await reloadAfterSave()
  } catch (err: any) {
    handleMemberSaveError(err, 'create')
  } finally {
    savingMember.value = false
  }
}

// The member is saved at this point: a failing reload must not look like a failed save
const reloadAfterSave = async (): Promise<void> => {
  try {
    await refreshMembers()
    await store.fetchStats()
  } catch (err) {
    logger.error('Failed to reload members after save', err)
  }
}

const saveMember = async (data: MemberCreate | MemberUpdate): Promise<void> => {
  if (!selectedMember.value) return
  savingMember.value = true
  memberFormServerIssues.value = null
  try {
    const updated = await store.updateMember(selectedMember.value.id, data as MemberUpdate)
    notify.success(t('members.page.notify.memberUpdated'))
    if (updated.ldapMailSynced === false) notify.warn(t('members.page.notify.ldapMailBoardOnly'))
    editDialogVisible.value = false
    await reloadAfterSave()
  } catch (err: any) {
    handleMemberSaveError(err, 'edit')
  } finally {
    savingMember.value = false
  }
}

/** Row numbers and reasons from the server, never the rows themselves */
const importRowErrorsText = (errors: Array<{ row: number; message: string }>): string =>
  t('members.page.notify.importRowErrors', {
    count: errors.length,
    rows: errors.slice(0, 5).map((e) => `${e.row}: ${e.message}`).join('; '),
  })

// Backend returns an object; the legacy array shape (`length`) is still tolerated below
type ImportResponse = {
  imported?: number
  length?: number
  linkedToLdap?: number
  unmatchedMembers?: number
  errors?: Array<{ row: number; message: string }>
}

const handleImport = async (members: MemberCreate[]): Promise<void> => {
  try {
    logger.info(`Importing ${members.length} members...`)
    const response = await $api<ImportResponse | null>('/members/import', {
      method: 'POST',
      body: { members, autoLinkLdap: true },
    })
    
    if (!response) {
      throw new Error(t('members.page.notify.emptyResponse'))
    }

    const importedCount = response?.imported || response?.length || 0

    if (importedCount === 0) {
      throw new Error(t('members.page.notify.noMembersImported'))
    }

    // Build success message with LDAP linking info
    let successDetail = t('members.page.notify.importedCount', { count: importedCount })
    if ((response.linkedToLdap ?? 0) > 0) {
      successDetail += t('members.page.notify.importedLinkedFragment', { count: response.linkedToLdap })
    }
    if ((response.unmatchedMembers ?? 0) > 0) {
      successDetail += t('members.page.notify.importedUnmatchedFragment', { count: response.unmatchedMembers })
    }

    notify.success(successDetail, { title: t('members.page.notify.importCompleteTitle'), life: 5000 })
    if (response.errors?.length) notify.warn(importRowErrorsText(response.errors), { life: 15000 })
    importDialogVisible.value = false
    await refreshMembers()
    await store.fetchStats()

    // If there are unmatched members, suggest opening the bulk link dialog
    if ((response.unmatchedMembers ?? 0) > 0) {
      setTimeout(() => {
        notify.info(t('members.page.notify.openBulkLinkHint'), { title: t('members.page.notify.ldapLinkingTitle'), life: 4000 })
      }, 1000)
    }
  } catch (err: any) {
    logger.error('Import failed', err)
    const rowErrors = err?.data?.errors
    notify.error(Array.isArray(rowErrors) && rowErrors.length ? importRowErrorsText(rowErrors) : err?.message || t('members.page.notify.importFailed'))
  }
}

const terminationDate = ref<Date | null>(null)
const terminationDialogVisible = ref(false)
const terminationMemberData = ref<Member | null>(null)

const terminateMember = (member: Member): void => {
  terminationMemberData.value = member
  terminationDate.value = computeStatutoryEndDate()
  terminationDialogVisible.value = true
}

const confirmTermination = async (): Promise<void> => {
  if (!terminationMemberData.value || !terminationDate.value) return

  try {
    await store.terminateMembership(terminationMemberData.value.id, toIsoDate(new Date(terminationDate.value)))

    notify.success(t('members.page.notify.membershipTerminated'))
    terminationDialogVisible.value = false
    await refreshMembers()
  } catch (err: any) {
    notify.error(err?.message || t('members.page.notify.terminationFailed'))
  }
}

const downloadTerminationPdf = async (member: Member): Promise<void> => {
  try {
    const blob = await store.generateTerminationPdf(member.id)
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `termination-${member.membershipNumber || member.id}.pdf`
    a.click()
    // Revoking synchronously can cancel the download in some browsers
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  } catch (err: any) {
    notify.error(err?.message || t('members.page.notify.downloadTerminationFailed'))
  }
}

const openLinkLdapDialog = (member: Member): void => {
  selectedMember.value = member
  linkLdapDialogVisible.value = true
}

const copyToClipboard = async (value: string): Promise<void> => {
  try {
    await navigator.clipboard.writeText(value)
    notify.success(t('members.page.notify.copiedToClipboard'))
  } catch (err: any) {
    notify.error(err?.message || t('members.page.notify.copyFailed'))
  }
}

const getLdapLinkTooltip = (member: Member): string => {
  return member.ldapUid ? t('members.page.tooltips.ldapLinked', { uid: member.ldapUid }) : t('members.page.tooltips.linkLdapUser')
}

const confirmUnlinkLdap = (member: Member): void => {
  confirm(
    t('members.page.confirm.unlinkLdap.message', { name: `${member.firstName} ${member.lastName}` }),
    t('members.page.confirm.unlinkLdap.title'),
    { type: 'warning' }
  ).then(async () => {
    try {
      await $api(`/members/${member.id}/unlink-ldap`, { method: 'POST' })
      notify.success(t('members.page.notify.ldapUnlinked'))
      await refreshMembers()
    } catch (err: any) {
      notify.error(err?.message || t('members.page.notify.unlinkFailed'))
    }
  }).catch(() => {})
}

const confirmCreateLdapUser = (member: Member): void => {
  confirm(
    t('members.page.confirm.createLdapUser.message', { name: `${member.firstName} ${member.lastName}` }),
    t('members.page.confirm.createLdapUser.title'),
    { type: 'info' }
  ).then(async () => {
    if (creatingLdapUserId.value) return

    creatingLdapUserId.value = member.id
    try {
      const result = await store.createLdapUserForMember(member.id)
      createdLdapUser.value = {
        memberName: `${member.firstName} ${member.lastName}`,
        uid: result.uid,
        password: result.password,
      }
      createLdapUserDialogVisible.value = true
      notify.success(t('members.page.notify.ldapUserCreated'))
      await refreshMembers()
    } catch (err: any) {
      notify.error(formatApiError(err))
    } finally {
      creatingLdapUserId.value = null
    }
  }).catch(() => {})
}

const confirmDeleteMember = (member: Member): void => {
  const name = `${member.firstName} ${member.lastName}`
  confirm(
    member.ldapUid
      ? t('members.page.confirm.deleteMember.messageWithLdap', { name })
      : t('members.page.confirm.deleteMember.message', { name }),
    t('members.page.confirm.deleteMember.title'),
    { type: 'warning' }
  ).then(async () => {
    try {
      await store.deleteMember(member.id)
      notify.success(t('members.page.notify.memberDeleted'))
      await refreshMembers()
      await store.fetchStats()
    } catch (err: any) {
      notify.error(err?.message || t('members.page.notify.deleteFailed'))
    }
  }).catch(() => {})
}

const handleLdapUserLinked = async (ldapUid: string): Promise<void> => {
  notify.success(t('members.page.notify.ldapUserLinked', { uid: ldapUid }))
  await refreshMembers()
}

const handleBulkLdapLinked = async (): Promise<void> => {
  // The dialog itself shows the success toast
  bulkLinkLdapDialogVisible.value = false
  await refreshMembers()
}
</script>
