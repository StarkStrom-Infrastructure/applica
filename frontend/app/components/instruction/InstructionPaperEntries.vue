<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
/** The board records "instruction received" on paper for one member; counts like a confirmed signature. */
import type { Instruction, PaperEntry } from '~/types/instructions'

const props = defineProps<{ memberId: number }>()
const { t, d } = useI18n()
const store = useInstructionsStore()
const notify = useNotification()
const { confirm } = useConfirm()

const entries = ref<PaperEntry[]>([])
const instructions = ref<Instruction[]>([])
const editingId = ref<number | null>(null)
const form = reactive({ instructionId: null as number | null, receivedOn: '', note: '' })
const busy = ref(false)
const today = todayIso()

async function load(): Promise<void> {
  entries.value = await store.listPaper(props.memberId)
}
onMounted(async () => {
  try {
    instructions.value = (await store.list()).filter((i) => i.active)
    await load()
  } catch {
    notify.error(t('instructions.paper.failed'))
  }
})

function edit(e: PaperEntry): void {
  editingId.value = e.id
  form.instructionId = e.instructionId
  form.receivedOn = e.receivedOn.slice(0, 10)
  form.note = e.note ?? ''
}
function reset(): void {
  editingId.value = null
  form.instructionId = null
  form.receivedOn = ''
  form.note = ''
}

async function save(): Promise<void> {
  if (!form.instructionId || !form.receivedOn) {
    notify.error(t('instructions.paper.required'))
    return
  }
  busy.value = true
  try {
    if (editingId.value) await store.updatePaper(editingId.value, { receivedOn: form.receivedOn, note: form.note.trim() || null })
    else await store.addPaper(props.memberId, { instructionId: form.instructionId, receivedOn: form.receivedOn, ...(form.note.trim() ? { note: form.note.trim() } : {}) })
    reset()
    await load()
    notify.success(t('instructions.paper.saved'))
  } catch {
    notify.error(t('instructions.paper.failed'))
  } finally {
    busy.value = false
  }
}

async function remove(e: PaperEntry): Promise<void> {
  try {
    await confirm(t('instructions.paper.deleteText'), t('common.actions.delete'))
    await store.deletePaper(e.id)
    await load()
  } catch (err) {
    if (err !== 'cancel') notify.error(t('instructions.paper.failed'))
  }
}
</script>

<template>
  <div>
    <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2">{{ t('instructions.paper.title') }}</h3>
    <p class="text-sm opacity-80 mt-0">{{ t('instructions.paper.hint') }}</p>
    <el-table :data="entries" size="small" class="mb-3">
      <template #empty>{{ t('instructions.paper.empty') }}</template>
      <el-table-column :label="t('instructions.columns.instruction')" min-width="150">
        <template #default="{ row }">{{ row.instructionName }} ({{ t('instructions.my.version', { version: row.version }) }})</template>
      </el-table-column>
      <el-table-column :label="t('instructions.paper.receivedOn')" width="120">
        <template #default="{ row }">{{ d(new Date(row.receivedOn), 'short') }}</template>
      </el-table-column>
      <el-table-column prop="note" :label="t('instructions.paper.note')" min-width="120" />
      <el-table-column width="150">
        <template #default="{ row }">
          <el-button size="small" link @click="edit(row as PaperEntry)">{{ t('common.actions.edit') }}</el-button>
          <el-button size="small" link type="danger" @click="remove(row as PaperEntry)">{{ t('common.actions.delete') }}</el-button>
        </template>
      </el-table-column>
    </el-table>
    <el-form label-position="top" class="grid gap-x-4 sm:grid-cols-3" @submit.prevent="save">
      <el-form-item :label="t('instructions.columns.instruction')">
        <el-select v-model="form.instructionId" :disabled="!!editingId" class="w-full">
          <el-option v-for="i in instructions" :key="i.id" :label="`${i.name} (${t('instructions.my.version', { version: i.version })})`" :value="i.id" />
        </el-select>
      </el-form-item>
      <el-form-item :label="t('instructions.paper.receivedOn')">
        <el-date-picker v-model="form.receivedOn" type="date" value-format="YYYY-MM-DD" :disabled-date="(x: Date) => x.toISOString().slice(0, 10) > today" class="w-full" />
      </el-form-item>
      <el-form-item :label="t('instructions.paper.note')">
        <el-input v-model="form.note" maxlength="500" />
      </el-form-item>
      <div class="sm:col-span-3">
        <el-button type="primary" native-type="submit" :loading="busy">{{ editingId ? t('common.actions.save') : t('instructions.paper.add') }}</el-button>
        <el-button v-if="editingId" @click="reset">{{ t('common.actions.cancel') }}</el-button>
      </div>
    </el-form>
  </div>
</template>
