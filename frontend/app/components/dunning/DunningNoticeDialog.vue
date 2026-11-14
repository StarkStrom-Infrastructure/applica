<template>
  <el-dialog
    v-model="visible"
    :title="dialogTitle"
    :close-on-click-modal="false"
    class="w-full max-w-2xl m-4"
  >
    <div class="space-y-4">
      <p class="text-sm font-semibold">{{ recipientsLabel }}</p>

      <div v-if="!caseItem">
        <label class="block text-sm font-semibold mb-2" for="dunning-semesters">{{ t('dunning.dialog.semesters') }}</label>
        <el-select
          id="dunning-semesters"
          v-model="semesters"
          multiple
          class="w-full"
          :aria-label="t('dunning.dialog.semesters')"
        >
          <el-option
            v-for="semester in semesterOptions"
            :key="semester"
            :label="semesterLabel(semester)"
            :value="semester"
          />
        </el-select>
      </div>

      <div v-if="!caseItem">
        <label class="block text-sm font-semibold mb-2">{{ t('dunning.dialog.chargebackFee') }}</label>
        <el-input-number
          v-model="chargebackFee"
          :min="0"
          :max="1000"
          :precision="2"
          :step="1"
          :aria-label="t('dunning.dialog.chargebackFee')"
        />
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('dunning.dialog.dueDate') }}</label>
        <el-date-picker
          v-model="dueDate"
          type="date"
          value-format="YYYY-MM-DD"
          format="DD.MM.YYYY"
          class="w-full"
          :aria-label="t('dunning.dialog.dueDate')"
        />
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('dunning.dialog.signerPhone') }}</label>
        <el-input v-model="signerPhone" :aria-label="t('dunning.dialog.signerPhone')" />
        <p class="text-xs text-text-secondary mt-1">{{ t('dunning.dialog.signer', { name: signerName }) }}</p>
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('dunning.dialog.freeText') }}</label>
        <el-input
          v-model="freeText"
          type="textarea"
          :rows="2"
          maxlength="2000"
          :aria-label="t('dunning.dialog.freeText')"
        />
      </div>

      <div v-if="previewData" class="space-y-2">
        <p class="text-sm"><strong>{{ t('dunning.dialog.to') }}:</strong> {{ previewData.recipient || t('dunning.dialog.noRecipient') }}</p>
        <p class="text-sm"><strong>{{ t('dunning.dialog.subject') }}:</strong> {{ previewData.subject }}</p>
        <pre class="max-h-72 overflow-auto whitespace-pre-wrap rounded border border-solid border-[--el-border-color] p-3 text-xs">{{ previewData.text }}</pre>
        <p v-if="members.length > 1" class="text-xs text-text-secondary">{{ t('dunning.dialog.previewFirstOnly') }}</p>
      </div>
    </div>

    <template #footer>
      <el-button plain @click="visible = false">{{ t('common.actions.cancel') }}</el-button>
      <el-button :disabled="!formValid" :loading="busy" @click="loadPreview">{{ t('dunning.dialog.preview') }}</el-button>
      <el-button :disabled="!previewData" :loading="busy" @click="openPdf">{{ t('dunning.dialog.pdf') }}</el-button>
      <p v-if="plan" class="mr-3 inline-block text-sm">
        {{ t('dunning.dialog.confirmSend', { count: plan.count, skipped: plan.total - plan.count }) }}
      </p>
      <el-button type="warning" :disabled="!previewData" :loading="busy" @click="send">{{ sendLabel }}</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
/**
 * First notice for the selected members, or the second notice of one case.
 * Sending needs a preview first, and the preview is dropped when a field
 * changes, so what goes out is what the board has seen.
 */
import { computed, ref, watch } from 'vue'
import type { Member } from '~/types/member'
import type { DunningCase, DunningDryRun, DunningNoticeBody, DunningPreview } from '~/types/dunning'

const visible = defineModel<boolean>('visible', { required: true })
const props = withDefaults(
  defineProps<{ members?: Member[]; caseItem?: DunningCase | null }>(),
  { members: () => [], caseItem: null }
)
const emit = defineEmits<{ done: [] }>()

const { t } = useI18n()
const store = useDunningStore()
const notify = useNotification()

const DEFAULT_DUE_DAYS = 14

const isoDay = (date: Date): string => date.toLocaleDateString('sv-SE')
const inDays = (days: number): string => isoDay(new Date(Date.now() + days * 86_400_000))

function recentSemesters(now = new Date()): string[] {
  const month = now.getMonth() + 1
  let year = now.getFullYear()
  let summer = month >= 4 && month <= 9
  if (month < 4) year -= 1
  const result: string[] = []
  for (let i = 0; i < 8; i++) {
    result.push(summer ? `SS ${year}` : `WS ${year}/${String((year + 1) % 100).padStart(2, '0')}`)
    if (summer) year -= 1
    summer = !summer
  }
  return result
}

const semesterOptions = recentSemesters()
const semesters = ref<string[]>([])
const chargebackFee = ref(0)
const dueDate = ref(inDays(DEFAULT_DUE_DAYS))
const access = store.access.allowed ? store.access : null
const signerName = access?.signerName ?? ''
const signerPhone = ref(access?.signerPhone ?? '')
const freeText = ref('')
const previewData = ref<DunningPreview | null>(null)
const plan = ref<DunningDryRun | null>(null)
const busy = ref(false)

function semesterLabel(semester: string): string {
  const [kind, period] = semester.split(' ')
  return t(`dunning.semester.${kind}`, { period })
}

// A return-debit case without a notice gets the Rücklastschrift-Info first
const noticeKind = computed<'second' | 'return'>(() =>
  props.caseItem?.origin === 'sepa_return' && !props.caseItem.noticeSent ? 'return' : 'second'
)
const dialogTitle = computed(() =>
  noticeKind.value === 'return' && props.caseItem
    ? t('dunning.dialog.returnTitle')
    : props.caseItem
      ? t('dunning.dialog.secondTitle')
      : t('dunning.dialog.firstTitle')
)
const recipientsLabel = computed(() =>
  props.caseItem
    ? `${props.caseItem.firstName} ${props.caseItem.lastName}`
    : t('dunning.dialog.recipients', props.members.length)
)
const sendLabel = computed(() =>
  props.caseItem || plan.value ? t('dunning.dialog.sendOne') : t('dunning.dialog.send', props.members.length)
)
const formValid = computed(
  () => !!dueDate.value && dueDate.value > isoDay(new Date()) && (!!props.caseItem || semesters.value.length > 0)
)

const body = computed<DunningNoticeBody>(() => ({
  dueDate: dueDate.value,
  signerPhone: signerPhone.value || undefined,
  freeText: freeText.value || undefined,
  ...(props.caseItem
    ? {}
    : { semesters: semesters.value, chargebackFeeCents: Math.round(chargebackFee.value * 100) }),
}))

watch(body, () => {
  previewData.value = null
  plan.value = null
})
watch(visible, () => {
  plan.value = null
})

const previewBody = (): DunningNoticeBody & { memberId?: number } =>
  props.caseItem ? body.value : { ...body.value, memberId: props.members[0]?.id }

async function run(action: () => Promise<void>): Promise<void> {
  busy.value = true
  try {
    await action()
  } catch (err) {
    notify.error(t('dunning.notify.failed'), { data: err })
  } finally {
    busy.value = false
  }
}

const loadPreview = (): Promise<void> =>
  run(async () => {
    // A field changed while this was on its way: the answer no longer fits the form
    const asked = JSON.stringify(body.value)
    const answer = await store.preview(previewBody(), props.caseItem?.id, noticeKind.value)
    if (JSON.stringify(body.value) === asked) previewData.value = answer
  })

const openPdf = (): Promise<void> =>
  run(async () => {
    openBlob(await store.previewPdf(previewBody(), props.caseItem?.id, noticeKind.value))
  })

const send = (): Promise<void> =>
  run(async () => {
    if (props.caseItem) {
      await store.sendSecond(props.caseItem.id, body.value, noticeKind.value)
      notify.success(t('dunning.notify.sent', 1))
    } else {
      const ids = props.members.map((m) => m.id)
      // Two steps: the server counts first, the board confirms that number
      if (!plan.value) {
        const dry = await store.dryRun(ids, body.value)
        if (dry.count === 0) notify.warn(t('dunning.notify.nothingToSend'))
        else plan.value = dry
        return
      }
      const results = await store.sendFirst(ids, body.value, plan.value.hash)
      const sent = results.filter((r) => r.status === 'sent').length
      if (sent > 0) notify.success(t('dunning.notify.sent', sent))
      const skipped = results.flatMap((r) => (r.status === 'skipped' ? [r] : []))
      if (skipped.length > 0) {
        const byId = new Map(props.members.map((m) => [m.id, m]))
        const details = skipped
          .map((r) => `${byId.get(r.memberId)?.lastName ?? r.memberId}: ${t(`dunning.skip.${r.reason}`)}`)
          .join(', ')
        notify.warn(t('dunning.notify.skipped', { details }))
      }
    }
    emit('done')
    visible.value = false
  })
</script>
