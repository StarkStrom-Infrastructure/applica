<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
/** The member's instructions with status; signing uses the application's signature pad and place field. */
import type { OwnInstruction, InstructionStatus } from '~/types/instructions'

const { t, d } = useI18n()
const store = useInstructionsStore()
const notify = useNotification()

const items = ref<OwnInstruction[]>([])
const failed = ref(false)
const signing = ref<OwnInstruction | null>(null)
const place = ref('')
const signature = ref('')
const errors = reactive({ place: '', signature: '' })
const busy = ref(false)

const TAG: Record<InstructionStatus, 'info' | 'warning' | 'success' | 'danger'> = {
  open: 'info', signed: 'warning', done: 'success', expired: 'danger', outdated: 'danger',
}
const date = (v: string | null): string => (v ? d(new Date(v), 'short') : '')

async function load(): Promise<void> {
  try {
    items.value = await store.fetchOwn()
    failed.value = false
  } catch {
    failed.value = true
  }
}
onMounted(load)

const canSign = (i: OwnInstruction): boolean => i.status === 'open' || i.status === 'expired' || i.status === 'outdated'

function start(i: OwnInstruction): void {
  signing.value = i
  place.value = ''
  signature.value = ''
  errors.place = errors.signature = ''
}

async function submit(): Promise<void> {
  const i = signing.value
  if (!i) return
  errors.place = place.value.trim() ? '' : t('application.errors.signatureRequired')
  errors.signature = signature.value ? '' : t('application.errors.signatureRequired')
  if (errors.place || errors.signature) return
  busy.value = true
  try {
    await store.sign(i.id, { version: i.version, signaturePng: signature.value, signedPlace: place.value.trim() })
    notify.success(t('instructions.my.signed'))
    signing.value = null
    await load()
  } catch (err) {
    notify.error((err as { statusCode?: number })?.statusCode === 409 ? t('instructions.my.changed') : t('instructions.my.failed'))
    await load()
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section v-if="items.length > 0 || failed" class="mb-4">
    <h2 class="text-lg font-semibold mb-2">{{ t('instructions.my.title') }}</h2>
    <el-alert v-if="failed" type="error" :title="t('instructions.my.loadFailed')" :closable="false" show-icon />
    <el-card v-for="i in items" :key="i.id" class="mb-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <strong>{{ i.name }}</strong>
        <el-tag :type="TAG[i.status]">{{ t(`instructions.status.${i.status}`) }}</el-tag>
      </div>
      <p class="text-xs opacity-70 mt-1 mb-0">
        <template v-if="i.status === 'done'">
          {{ t('instructions.my.confirmedOn', { date: date(i.confirmedAt) }) }}
          {{ i.validUntil ? t('instructions.my.validUntil', { date: date(i.validUntil) }) : t('instructions.my.validOnce') }}
        </template>
        <template v-else-if="i.status === 'signed'">{{ t('instructions.my.waiting', { date: date(i.signedAt) }) }}</template>
        <template v-else-if="i.status === 'expired'">{{ t('instructions.my.expiredOn', { date: date(i.validUntil) }) }}</template>
        <template v-else-if="i.status === 'outdated'">{{ t('instructions.my.outdated') }}</template>
      </p>
      <el-button v-if="canSign(i)" class="mt-2" type="primary" @click="start(i)">{{ t('instructions.my.sign') }}</el-button>
    </el-card>

    <el-dialog :model-value="!!signing" :title="signing?.name" class="w-full max-w-2xl m-4" @close="signing = null">
      <template v-if="signing">
        <p class="whitespace-pre-line text-sm">{{ signing.description || t('instructions.my.noText') }}</p>
        <p class="text-xs opacity-70">{{ t('instructions.my.version', { version: signing.version }) }}</p>
        <p class="text-sm">{{ t('instructions.my.signHint') }}</p>
        <div class="grid gap-4">
          <FormField :label="t('application.fields.signedPlace')" :error="errors.place">
            <el-input v-model="place" maxlength="255" />
          </FormField>
          <FormField :label="t('application.signature.label')" :error="errors.signature" :wrap="false">
            <FormSignaturePad v-model="signature" />
          </FormField>
        </div>
      </template>
      <template #footer>
        <el-button @click="signing = null">{{ t('common.actions.cancel') }}</el-button>
        <el-button type="primary" :loading="busy" @click="submit">{{ t('instructions.my.submit') }}</el-button>
      </template>
    </el-dialog>
  </section>
</template>
