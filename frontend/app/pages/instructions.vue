<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
/**
 * Instructions (Unterweisungen): confirmations for instructors and the board;
 * the board also manages instructions, assignments and sees the overview.
 */
import type { Instruction, InstructionStatus, Overview } from '~/types/instructions'
import type { Member } from '~/types/member'

definePageMeta({ middleware: 'authorized' })

const { t, d } = useI18n()
const store = useInstructionsStore()
const fieldsStore = useCoursesAndFieldsStore()
const notify = useNotification()

await useAsyncData('instructions-access', async () => {
  await store.fetchAccess()
  return true
})
const isBoard = computed(() => store.access.board)
// Field leaders (area leads) read the overview; confirming needs instructor or board
const canView = computed(() => isBoard.value || store.access.viewer)
const canConfirm = computed(() => isBoard.value || store.access.instructor)
const tab = ref('confirmations')

// Definitions
const instructions = ref<Instruction[]>([])
const editing = ref<Instruction | null>(null)
const creating = ref(false)
const form = reactive({
  name: '', description: '', once: true, validityMonths: 12, appliesToAll: false, active: true, sortOrder: 0,
  fieldIds: [] as number[], bumpVersion: false,
})
const saving = ref(false)

async function loadInstructions(): Promise<void> {
  instructions.value = await store.list()
}

function openForm(i: Instruction | null): void {
  creating.value = !i
  editing.value = i
  Object.assign(form, {
    name: i?.name ?? '', description: i?.description ?? '', once: i ? i.validityMonths === null : true,
    validityMonths: i?.validityMonths ?? 12, appliesToAll: i?.appliesToAll ?? false, active: i?.active ?? true,
    sortOrder: i?.sortOrder ?? 0, fieldIds: [...(i?.fieldIds ?? [])], bumpVersion: false,
  })
  formOpen.value = true
}
const formOpen = ref(false)

async function saveForm(): Promise<void> {
  if (!form.name.trim()) return
  saving.value = true
  const body = {
    name: form.name.trim(), description: form.description, validityMonths: form.once ? null : form.validityMonths,
    appliesToAll: form.appliesToAll, active: form.active, sortOrder: form.sortOrder, fieldIds: form.fieldIds,
  }
  try {
    if (editing.value) await store.update(editing.value.id, { ...body, bumpVersion: form.bumpVersion })
    else await store.create(body)
    formOpen.value = false
    await Promise.all([loadInstructions(), loadOverview()])
    notify.success(t('instructions.admin.saved'))
  } catch {
    notify.error(t('instructions.admin.failed'))
  } finally {
    saving.value = false
  }
}

// Assignments
const assignFor = ref<Instruction | null>(null)
const assigned = ref<{ memberId: number; firstName: string; lastName: string }[]>([])
const candidates = ref<Member[]>([])
const pick = ref<number | null>(null)

async function openAssign(i: Instruction): Promise<void> {
  assignFor.value = i
  pick.value = null
  candidates.value = []
  assigned.value = await store.listAssignments(i.id)
}
async function searchMembers(q: string): Promise<void> {
  if (q.trim().length < 2) return
  candidates.value = await useNuxtApp().$api<Member[]>('/members', { query: { search: q.trim(), limit: 20 } })
}
async function addAssignment(): Promise<void> {
  if (!assignFor.value || !pick.value) return
  try {
    await store.assign(assignFor.value.id, pick.value)
    assigned.value = await store.listAssignments(assignFor.value.id)
    pick.value = null
    await loadOverview()
  } catch {
    notify.error(t('instructions.admin.failed'))
  }
}
async function removeAssignment(memberId: number): Promise<void> {
  if (!assignFor.value) return
  await store.unassign(assignFor.value.id, memberId)
  assigned.value = await store.listAssignments(assignFor.value.id)
  await loadOverview()
}

// Overview
const overview = ref<Overview>({ instructions: [], rows: [] })
const onlyMissing = ref(false)
const loadingOverview = ref(false)
const paperFor = ref<{ id: number; name: string } | null>(null)

async function loadOverview(): Promise<void> {
  if (!canView.value) return
  loadingOverview.value = true
  try {
    overview.value = await store.fetchOverview(onlyMissing.value)
  } finally {
    loadingOverview.value = false
  }
}
watch(onlyMissing, loadOverview)

const TAG: Record<InstructionStatus, 'info' | 'warning' | 'success' | 'danger'> = {
  open: 'info', signed: 'warning', done: 'success', expired: 'danger', outdated: 'danger',
}

const exportCsv = (): Promise<void> =>
  store.download('/instructions/overview.csv', 'instructions.csv', { missing: String(onlyMissing.value) })

onMounted(async () => {
  if (canView.value) tab.value = 'overview'
  if (isBoard.value) await Promise.all([loadInstructions(), fieldsStore.fetchFieldsAndCourses()])
  await loadOverview()
})
</script>

<template>
  <div>
    <el-card class="m-4">
      <el-alert v-if="!canView && !canConfirm" type="warning" :title="t('instructions.noAccess')" :closable="false" show-icon />
      <template v-else>
        <h1 class="text-xl font-bold mt-0">{{ t('instructions.title') }}</h1>
        <el-tabs v-model="tab">
          <el-tab-pane v-if="canView" :label="t('instructions.tabs.overview')" name="overview">
            <div class="flex flex-wrap items-center gap-3 mb-3">
              <el-switch v-model="onlyMissing" :active-text="t('instructions.admin.onlyMissing')" />
              <el-button @click="exportCsv">{{ t('instructions.admin.exportCsv') }}</el-button>
            </div>
            <el-table v-loading="loadingOverview" :data="overview.rows" stripe>
              <template #empty>{{ t('instructions.admin.emptyOverview') }}</template>
              <el-table-column :label="t('instructions.columns.member')" min-width="170" fixed>
                <template #default="{ row }">{{ row.lastName }}, {{ row.firstName }}</template>
              </el-table-column>
              <el-table-column v-for="i in overview.instructions" :key="i.id" :label="i.name" min-width="140">
                <template #default="{ row }">
                  <span v-if="!row.cells[i.id]" class="opacity-50">-</span>
                  <el-tag v-else :type="TAG[row.cells[i.id].status as InstructionStatus]">
                    {{ t(`instructions.status.${row.cells[i.id].status}`) }}
                    <template v-if="row.cells[i.id].validUntil"> / {{ d(new Date(row.cells[i.id].validUntil), 'short') }}</template>
                  </el-tag>
                  <el-button
                    v-if="isBoard && row.cells[i.id]?.recordId"
                    size="small"
                    link
                    @click="store.download(`/instructions/records/${row.cells[i.id].recordId}/pdf`, `unterweisung-${row.cells[i.id].recordId}.pdf`)"
                  >{{ t('instructions.admin.recordPdf') }}</el-button>
                </template>
              </el-table-column>
              <el-table-column v-if="isBoard" width="150">
                <template #default="{ row }">
                  <el-button size="small" link @click="paperFor = { id: row.memberId, name: `${row.firstName} ${row.lastName}` }">{{ t('instructions.paper.record') }}</el-button>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>

          <el-tab-pane v-if="canConfirm" :label="t('instructions.tabs.confirmations')" name="confirmations" lazy>
            <InstructionConfirmations />
          </el-tab-pane>

          <el-tab-pane v-if="isBoard" :label="t('instructions.tabs.manage')" name="manage">
            <el-button type="primary" class="mb-3" @click="openForm(null)">{{ t('common.actions.create') }}</el-button>
            <el-table :data="instructions" stripe>
              <el-table-column prop="name" :label="t('instructions.columns.instruction')" min-width="170" />
              <el-table-column prop="version" :label="t('instructions.admin.version')" width="90" />
              <el-table-column :label="t('instructions.admin.validity')" width="120">
                <template #default="{ row }">{{ row.validityMonths ? t('instructions.admin.months', { n: row.validityMonths }) : t('instructions.admin.once') }}</template>
              </el-table-column>
              <el-table-column :label="t('instructions.admin.appliesTo')" min-width="170">
                <template #default="{ row }">
                  {{ row.appliesToAll ? t('instructions.admin.everyone') : fieldsStore.fields.filter((f) => row.fieldIds.includes(f.id)).map((f) => f.name).join(', ') || '-' }}
                </template>
              </el-table-column>
              <el-table-column :label="t('instructions.admin.active')" width="90">
                <template #default="{ row }">{{ row.active ? t('common.yes') : t('common.no') }}</template>
              </el-table-column>
              <el-table-column width="210">
                <template #default="{ row }">
                  <el-button size="small" link @click="openForm(row as Instruction)">{{ t('common.actions.edit') }}</el-button>
                  <el-button size="small" link @click="openAssign(row as Instruction)">{{ t('instructions.admin.assignments') }}</el-button>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>
        </el-tabs>
      </template>
    </el-card>

    <el-dialog v-model="formOpen" :title="creating ? t('instructions.admin.create') : t('instructions.admin.edit')" class="w-full max-w-2xl m-4">
      <el-form label-position="top" @submit.prevent="saveForm">
        <el-form-item :label="t('instructions.admin.name')"><el-input v-model="form.name" maxlength="255" /></el-form-item>
        <el-form-item :label="t('instructions.admin.description')"><el-input v-model="form.description" type="textarea" :rows="8" /></el-form-item>
        <el-form-item :label="t('instructions.admin.validity')">
          <el-checkbox v-model="form.once">{{ t('instructions.admin.once') }}</el-checkbox>
          <el-input-number v-if="!form.once" v-model="form.validityMonths" :min="1" :max="600" class="ml-4" />
          <span v-if="!form.once" class="ml-2">{{ t('instructions.admin.monthsUnit') }}</span>
        </el-form-item>
        <el-form-item :label="t('instructions.admin.appliesTo')">
          <el-checkbox v-model="form.appliesToAll">{{ t('instructions.admin.everyone') }}</el-checkbox>
          <el-select v-if="!form.appliesToAll" v-model="form.fieldIds" multiple class="w-full mt-2" :placeholder="t('instructions.admin.fieldsPlaceholder')">
            <el-option v-for="f in fieldsStore.fields" :key="f.id" :label="f.name" :value="f.id" />
          </el-select>
        </el-form-item>
        <el-form-item><el-checkbox v-model="form.active">{{ t('instructions.admin.active') }}</el-checkbox></el-form-item>
        <el-form-item v-if="editing">
          <el-checkbox v-model="form.bumpVersion">{{ t('instructions.admin.bump', { version: editing.version + 1 }) }}</el-checkbox>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="formOpen = false">{{ t('common.actions.cancel') }}</el-button>
        <el-button type="primary" :loading="saving" @click="saveForm">{{ t('common.actions.save') }}</el-button>
      </template>
    </el-dialog>

    <el-dialog :model-value="!!assignFor" :title="t('instructions.admin.assignmentsOf', { name: assignFor?.name })" class="w-full max-w-xl m-4" @close="assignFor = null">
      <p class="text-sm opacity-80 mt-0">{{ t('instructions.admin.assignHint') }}</p>
      <el-table :data="assigned" size="small" class="mb-3">
        <template #empty>{{ t('instructions.admin.noAssignments') }}</template>
        <el-table-column :label="t('instructions.columns.member')"><template #default="{ row }">{{ row.firstName }} {{ row.lastName }}</template></el-table-column>
        <el-table-column width="110"><template #default="{ row }"><el-button size="small" link type="danger" @click="removeAssignment(row.memberId)">{{ t('instructions.admin.remove') }}</el-button></template></el-table-column>
      </el-table>
      <div class="flex gap-2">
        <el-select v-model="pick" :aria-label="t('instructions.admin.searchMember')" filterable remote :remote-method="searchMembers" class="flex-1" :placeholder="t('instructions.admin.searchMember')">
          <el-option v-for="m in candidates" :key="m.id" :label="`${m.firstName} ${m.lastName}`" :value="m.id" />
        </el-select>
        <el-button type="primary" :disabled="!pick" @click="addAssignment">{{ t('instructions.admin.assign') }}</el-button>
      </div>
    </el-dialog>

    <el-dialog :model-value="!!paperFor" :title="paperFor?.name" class="w-full max-w-3xl m-4" destroy-on-close @close="paperFor = null; loadOverview()">
      <InstructionPaperEntries v-if="paperFor" :member-id="paperFor.id" />
    </el-dialog>
  </div>
</template>
