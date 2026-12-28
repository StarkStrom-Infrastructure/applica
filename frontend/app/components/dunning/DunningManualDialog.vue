<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <el-dialog
    v-model="visible"
    :title="caseItem ? t('dunning.manual.editTitle') : t('dunning.manual.title')"
    :close-on-click-modal="false"
    class="w-full max-w-2xl m-4"
  >
    <div class="space-y-4">
      <p class="text-sm text-text-secondary m-0">{{ t('dunning.manual.hint') }}</p>

      <div>
        <label class="block text-sm font-semibold mb-2" for="manual-member">{{ t('dunning.page.columns.member') }}</label>
        <p v-if="caseItem" id="manual-member" class="m-0">{{ caseItem.firstName }} {{ caseItem.lastName }}</p>
        <el-select
          v-else
          id="manual-member"
          v-model="memberId"
          filterable
          remote
          :remote-method="searchMembers"
          :loading="searching"
          class="w-full"
          :placeholder="t('dunning.manual.memberSearch')"
          :aria-label="t('dunning.page.columns.member')"
        >
          <el-option v-for="m in found" :key="m.id" :label="memberLabel(m)" :value="m.id" />
        </el-select>
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2" for="manual-semesters">{{ t('dunning.dialog.semesters') }}</label>
        <el-select id="manual-semesters" v-model="semesters" multiple class="w-full" :aria-label="t('dunning.dialog.semesters')">
          <el-option v-for="semester in semesterOptions" :key="semester" :label="semesterLabel(semester)" :value="semester" />
        </el-select>
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('dunning.page.columns.amount') }} (€)</label>
        <el-input-number
          v-model="amount"
          :min="0.01"
          :max="100000"
          :precision="2"
          :step="1"
          :aria-label="t('dunning.page.columns.amount')"
          @change="amountTouched = true"
        />
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('dunning.manual.stage') }}</label>
        <el-radio-group v-model="stage" :aria-label="t('dunning.manual.stage')">
          <el-radio :value="1">{{ t('dunning.manual.stage1') }}</el-radio>
          <el-radio :value="2">{{ t('dunning.manual.stage2') }}</el-radio>
        </el-radio-group>
      </div>

      <div class="grid gap-4 sm:grid-cols-2">
        <div>
          <label class="block text-sm font-semibold mb-2">{{ t('dunning.manual.firstSentOn') }}</label>
          <el-date-picker v-model="firstSentOn" type="date" value-format="YYYY-MM-DD" format="DD.MM.YYYY" class="w-full" :aria-label="t('dunning.manual.firstSentOn')" />
        </div>
        <div>
          <label class="block text-sm font-semibold mb-2">{{ t('dunning.manual.firstDueDate') }}</label>
          <el-date-picker v-model="firstDueDate" type="date" value-format="YYYY-MM-DD" format="DD.MM.YYYY" class="w-full" :aria-label="t('dunning.manual.firstDueDate')" />
        </div>
        <template v-if="stage === 2">
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('dunning.manual.secondSentOn') }}</label>
            <el-date-picker v-model="secondSentOn" type="date" value-format="YYYY-MM-DD" format="DD.MM.YYYY" class="w-full" :aria-label="t('dunning.manual.secondSentOn')" />
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('dunning.manual.secondDueDate') }}</label>
            <el-date-picker v-model="secondDueDate" type="date" value-format="YYYY-MM-DD" format="DD.MM.YYYY" class="w-full" :aria-label="t('dunning.manual.secondDueDate')" />
          </div>
        </template>
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('dunning.manual.channel') }}</label>
        <el-radio-group v-model="channel" :aria-label="t('dunning.manual.channel')">
          <el-radio value="email">{{ t('dunning.manual.channelEmail') }}</el-radio>
          <el-radio value="letter">{{ t('dunning.manual.channelLetter') }}</el-radio>
        </el-radio-group>
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('dunning.manual.note') }}</label>
        <el-input v-model="note" type="textarea" :rows="2" maxlength="2000" :aria-label="t('dunning.manual.note')" />
      </div>
    </div>

    <template #footer>
      <el-button plain @click="visible = false">{{ t('common.actions.cancel') }}</el-button>
      <el-button type="warning" :disabled="!formValid" :loading="busy" @click="save">{{ t('dunning.manual.save') }}</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
/**
 * Records notices that were sent outside Applica, so the dunning state matches
 * reality. Nothing is sent: no mail, no PDF. Also edits such a case.
 */
import { computed, ref, watch } from 'vue'
import type { Member } from '~/types/member'
import type { DunningCase, DunningManualBody } from '~/types/dunning'

const visible = defineModel<boolean>('visible', { required: true })
const props = withDefaults(defineProps<{ caseItem?: DunningCase | null }>(), { caseItem: null })
const emit = defineEmits<{ done: [] }>()

const { t } = useI18n()
const store = useDunningStore()
const notify = useNotification()

const dayOf = (value: string | null | undefined): string => (value ? value.slice(0, 10) : '')
const item = props.caseItem
const feeCents = store.access.allowed ? store.access.semesterFeeCents : 0

const memberId = ref<number | null>(item?.memberId ?? null)
const found = ref<Member[]>([])
const searching = ref(false)
const semesters = ref<string[]>(item?.semesters ?? [])
const semesterOptions = [...new Set([...recentSemesters(), ...(item?.semesters ?? [])])]
const amount = ref((item?.amountCents ?? 0) / 100)
const amountTouched = ref(!!item)
const stage = ref<1 | 2>(item?.stage === 2 ? 2 : 1)
const firstSentOn = ref(dayOf(item?.firstSentAt))
const firstDueDate = ref(item?.firstDueDate ?? '')
const secondSentOn = ref(dayOf(item?.secondSentAt))
const secondDueDate = ref(item?.stage === 2 ? (item.dueDate ?? '') : '')
const channel = ref<'email' | 'letter'>(item?.manualChannel ?? 'email')
const note = ref(item?.manualNote ?? '')
const busy = ref(false)

function semesterLabel(semester: string): string {
  const [kind, period] = semester.split(' ')
  return t(`dunning.semester.${kind}`, { period })
}

const memberLabel = (m: Member): string => `${m.firstName} ${m.lastName}${m.membershipNumber ? ` (${m.membershipNumber})` : ''}`

async function searchMembers(search: string): Promise<void> {
  if (search.trim().length < 2) return
  searching.value = true
  try {
    found.value = await useNuxtApp().$api<Member[]>('/members', { query: { search, limit: 20 } })
  } catch (err) {
    notify.error(t('dunning.notify.failed'), { data: err })
  } finally {
    searching.value = false
  }
}

// Like a normal notice: the fee per semester, until the board types an amount
watch(semesters, (list) => {
  if (!amountTouched.value) amount.value = (feeCents * list.length) / 100
})

const formValid = computed(
  () =>
    !!memberId.value &&
    semesters.value.length > 0 &&
    amount.value > 0 &&
    !!firstSentOn.value &&
    !!firstDueDate.value &&
    (stage.value === 1 || (!!secondSentOn.value && !!secondDueDate.value))
)

const body = (): DunningManualBody => ({
  semesters: semesters.value,
  amountCents: Math.round(amount.value * 100),
  stage: stage.value,
  firstSentOn: firstSentOn.value,
  firstDueDate: firstDueDate.value,
  ...(stage.value === 2 ? { secondSentOn: secondSentOn.value, secondDueDate: secondDueDate.value } : {}),
  channel: channel.value,
  ...(note.value ? { note: note.value } : {}),
})

async function save(): Promise<void> {
  busy.value = true
  try {
    const warnings = props.caseItem
      ? await store.updateManual(props.caseItem.id, body())
      : await store.recordManual(memberId.value as number, body())
    notify.success(t('dunning.manual.saved'))
    if (warnings.length > 0) {
      notify.warn(t('dunning.manual.warnings', { details: warnings.map((w) => t(`dunning.manual.warning.${w}`)).join(', ') }))
    }
    emit('done')
    visible.value = false
  } catch (err) {
    notify.error(t('dunning.notify.failed'), { data: err })
  } finally {
    busy.value = false
  }
}
</script>
