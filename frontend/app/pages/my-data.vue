<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
import type { PublicationConsentText } from '~/types/auth'

definePageMeta({
  middleware: 'member',
})

const { t, d } = useI18n()
const store = useMyDataStore()
const notify = useNotification()
const instructionsStore = useInstructionsStore()
onMounted(() => instructionsStore.fetchAccess())

await useAsyncData('my-data', async () => {
  await store.fetch()
  return true
})

const m = computed(() => store.data)
const empty = computed(() => t('myData.empty'))
const show = (value: string | null | undefined): string => value || empty.value
const date = (value: string | null): string => (value ? d(new Date(value), 'short') : empty.value)

const street = computed(() => [m.value?.street, m.value?.houseNumber].filter(Boolean).join(' '))
const town = computed(() => [m.value?.postalCode, m.value?.city].filter(Boolean).join(' '))
const editing = ref(false)
const saving = ref(false)
const form = reactive({
  street: '', houseNumber: '', postalCode: '', city: '', country: '',
  phoneMobile: '', phoneLandline: '', emergencyContactName: '', emergencyContactPhone: '',
})
const FORM_KEYS = Object.keys(form) as (keyof typeof form)[]

function startEdit(): void {
  if (!m.value) return
  for (const key of FORM_KEYS) form[key] = m.value[key] ?? ''
  editing.value = true
}

async function save(): Promise<void> {
  const pair = Boolean(form.emergencyContactName.trim()) === Boolean(form.emergencyContactPhone.trim())
  if (!pair) {
    notify.error(t('myData.edit.emergencyPair'))
    return
  }
  saving.value = true
  try {
    await store.update(
      Object.fromEntries(FORM_KEYS.map((key) => [key, key === 'country' ? form[key].trim().toUpperCase() || null : form[key].trim() || null]))
    )
    editing.value = false
    notify.success(t('myData.edit.saved'))
  } catch (err) {
    notify.error((err as { statusCode?: number })?.statusCode === 400 ? t('myData.edit.invalid') : t('myData.edit.failed'))
  } finally {
    saving.value = false
  }
}

const consentText = ref<PublicationConsentText | null>(null)
const consentTextFailed = ref(false)
const consentBusy = ref(false)
const bannerDismissed = ref(false)

onMounted(async () => {
  try {
    consentText.value = await store.fetchConsentText()
  } catch {
    consentTextFailed.value = true
  }
})

async function answer(given: boolean): Promise<void> {
  consentBusy.value = true
  try {
    await store.setConsent(given)
    notify.success(t('myData.consent.done'))
  } catch {
    notify.error(t('myData.consent.failed'))
  } finally {
    consentBusy.value = false
  }
}

const consentState = computed(() => {
  const c = m.value
  if (!c) return ''
  if (c.publicationConsent === 'given' && c.publicationReconfirm) return t('myData.consent.state.reconfirm', { date: date(c.publicationConsentAt) })
  if (c.publicationConsent === 'given') return t('myData.consent.state.given', { date: date(c.publicationConsentAt), version: show(c.publicationConsentVersion) })
  if (c.publicationConsent === 'withdrawn') return t('myData.consent.state.withdrawn', { date: date(c.publicationConsentWithdrawnAt), version: show(c.publicationConsentWithdrawnVersion) })
  return t('myData.consent.state.unanswered')
})

const address = computed(() => [street.value, town.value].filter(Boolean).join(', '))
</script>

<template>
  <div class="max-w-3xl mx-auto p-4">
    <h1 class="text-2xl font-semibold mb-2">{{ t('myData.title') }}</h1>
    <p class="mb-4 text-sm opacity-80">{{ t('myData.hint') }}</p>

    <el-alert
      v-if="store.notLinked"
      type="warning"
      :title="t('myData.notLinked.title')"
      :description="t('myData.notLinked.text')"
      :closable="false"
      show-icon
    />
    <el-alert
      v-else-if="store.ambiguous"
      type="warning"
      :title="t('myData.ambiguous.title')"
      :description="t('myData.ambiguous.text')"
      :closable="false"
      show-icon
    />
    <el-alert v-else-if="store.failed" type="error" :title="t('myData.failed')" :closable="false" show-icon />

    <template v-else-if="m">
      <el-alert
        v-if="(m.publicationConsent === 'unanswered' || m.publicationReconfirm) && !bannerDismissed"
        type="info"
        :title="t(m.publicationReconfirm ? 'myData.consent.reconfirmBanner.title' : 'myData.consent.banner.title')"
        :description="t(m.publicationReconfirm ? 'myData.consent.reconfirmBanner.text' : 'myData.consent.banner.text')"
        :close-text="t('myData.consent.banner.dismiss')"
        show-icon
        class="consent-banner mb-4"
        @close="bannerDismissed = true"
      />

      <div class="mb-2 flex justify-end">
        <el-button v-if="!editing" @click="startEdit">{{ t('myData.edit.button') }}</el-button>
      </div>
      <el-form v-if="editing" label-position="top" class="mb-4 p-4 border rounded" @submit.prevent="save">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-x-4">
          <el-form-item :label="t('myData.edit.street')"><el-input v-model="form.street" maxlength="255" /></el-form-item>
          <el-form-item :label="t('myData.edit.houseNumber')"><el-input v-model="form.houseNumber" maxlength="20" /></el-form-item>
          <el-form-item :label="t('myData.edit.postalCode')"><el-input v-model="form.postalCode" maxlength="20" /></el-form-item>
          <el-form-item :label="t('myData.edit.city')"><el-input v-model="form.city" maxlength="100" /></el-form-item>
          <el-form-item :label="t('myData.edit.country')"><el-input v-model="form.country" maxlength="2" placeholder="DE" /></el-form-item>
          <el-form-item :label="t('myData.fields.phoneMobile')"><el-input v-model="form.phoneMobile" placeholder="+49 …" /></el-form-item>
          <el-form-item :label="t('myData.fields.phoneLandline')"><el-input v-model="form.phoneLandline" placeholder="+49 …" /></el-form-item>
          <el-form-item :label="t('myData.sections.emergency') + ': ' + t('myData.fields.emergencyName')"><el-input v-model="form.emergencyContactName" maxlength="200" /></el-form-item>
          <el-form-item :label="t('myData.sections.emergency') + ': ' + t('myData.fields.emergencyPhone')"><el-input v-model="form.emergencyContactPhone" placeholder="+49 …" /></el-form-item>
        </div>
        <el-button type="primary" :loading="saving" native-type="submit">{{ t('myData.edit.save') }}</el-button>
        <el-button :disabled="saving" @click="editing = false">{{ t('myData.edit.cancel') }}</el-button>
      </el-form>

      <el-descriptions :title="t('myData.sections.personal')" :column="1" border class="mb-4">
        <el-descriptions-item :label="t('myData.fields.membershipNumber')">{{ show(m.membershipNumber) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.name')">{{ m.firstName }} {{ m.lastName }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.address')">{{ show(address) }}</el-descriptions-item>
      </el-descriptions>

      <el-descriptions :title="t('myData.sections.contact')" :column="1" border class="mb-4">
        <el-descriptions-item :label="t('myData.fields.phoneMobile')">{{ show(m.phoneMobile) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.phoneLandline')">{{ show(m.phoneLandline) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.emailPrivate')">{{ show(m.emailPrivate) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.emailUniversity')">{{ show(m.emailUniversity) }}</el-descriptions-item>
      </el-descriptions>

      <el-descriptions :title="t('myData.sections.emergency')" :column="1" border class="mb-4">
        <el-descriptions-item :label="t('myData.fields.emergencyName')">{{ show(m.emergencyContactName) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.emergencyPhone')">{{ show(m.emergencyContactPhone) }}</el-descriptions-item>
      </el-descriptions>

      <el-descriptions :title="t('myData.sections.membership')" :column="1" border class="mb-4">
        <el-descriptions-item :label="t('myData.fields.membershipType')">{{ t(`members.form.membershipType.options.${m.membershipType}`) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.start')">{{ date(m.membershipStartDate) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.end')">{{ m.membershipEndDate ? date(m.membershipEndDate) : t('myData.ongoing') }}</el-descriptions-item>
      </el-descriptions>

      <el-descriptions :title="t('myData.sections.banking')" :column="1" border class="mb-4">
        <el-descriptions-item :label="t('myData.fields.paymentMethod')">{{ t(`members.form.paymentMethod.options.${m.paymentMethod}`) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.accountHolder')">{{ show(m.accountHolder) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.iban')">{{ show(m.ibanMasked) }}</el-descriptions-item>
        <el-descriptions-item :label="t('myData.fields.bic')">{{ show(m.bic) }}</el-descriptions-item>
      </el-descriptions>

      <InstructionMyList />

      <template v-if="instructionsStore.access.instructor">
        <h2 class="text-lg font-semibold mb-2">{{ t('instructions.tabs.confirmations') }}</h2>
        <div class="mb-4"><InstructionConfirmations /></div>
      </template>

      <h2 class="text-lg font-semibold mb-2">{{ t('myData.consent.title') }}</h2>
      <div class="mb-4 p-4 border rounded">
        <el-alert v-if="consentTextFailed" type="error" :title="t('myData.consent.textFailed')" :closable="false" show-icon />
        <template v-else-if="consentText">
          <p class="whitespace-pre-line text-sm mb-2">{{ consentText.body }}</p>
          <p class="text-xs opacity-70 mb-3">{{ t('myData.consent.versionLine', { version: consentText.version }) }}</p>
        </template>
        <p class="font-medium mb-3">{{ consentState }}</p>
        <el-button type="primary" :disabled="(m.publicationConsent === 'given' && !m.publicationReconfirm) || consentBusy || !consentText" @click="answer(true)">{{ t('myData.consent.give') }}</el-button>
        <el-button :disabled="m.publicationConsent === 'withdrawn' || consentBusy" @click="answer(false)">{{ m.publicationConsent === 'unanswered' ? t('myData.consent.decline') : t('myData.consent.withdraw') }}</el-button>
        <p class="text-xs opacity-70 mt-3">{{ t('myData.consent.withdrawNote') }}</p>
      </div>
    </template>
  </div>
</template>

<style scoped>
/* Element Plus resets the margin of alerts; the "Später" text sits top right, keep the title clear of it */
.consent-banner {
  margin-bottom: 1rem;
}
.consent-banner :deep(.el-alert__content) {
  padding-right: 4rem;
}
</style>
