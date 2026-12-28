<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
/**
 * Public membership application form - the online version of the paper
 * `Mitgliedsantrag`. Reachable without a login; the data only leaves the
 * browser when the last step is submitted.
 */
import { ref, computed, watch } from 'vue'
// Used as template tags inside <el-icon>, which needs a local import
import { IconCheckCircle } from '~/utils/icons'

definePageMeta({ layout: 'public' })

const { t } = useI18n()
const { $api } = useNuxtApp()
const notify = useNotification()
const { isValidEmail, isValidPhone, validateIbanFormat } = useFormValidation()
const { privacyUrl } = useRuntimeConfig().public
const { settings, statutesUrl } = usePublicSettings()
// Fills {orgName} and the like in the form's texts
const orgText = (key: string): string =>
  t(key, { orgName: settings.value.orgName, creditorName: settings.value.creditorName, creditorId: settings.value.creditorId ?? '' })

type DeclarationKey = 'statutes' | 'sepa' | 'nda' | 'privacy' | 'publication'
type Declaration = { key: DeclarationKey; title: string; body: string; confirmation: string; optional?: boolean }
type Metadata = {
  courses: Array<{ id: number; name: string; university: string | null }>
  fields: Array<{ id: number; name: string }>
  declarations?: { version: string; privacyNote: string; items: Declaration[] }
}
const { data: metadata } = await useAsyncData<Metadata>('application-metadata', () =>
  $api('/membership-applications/metadata')
)

const declarations = computed<Declaration[]>(() => metadata.value?.declarations?.items ?? [])

/** Maps a declaration to the form field that holds its checkbox */
const CONSENT_FIELDS = {
  statutes: 'consentStatutes',
  sepa: 'consentSepa',
  nda: 'consentNda',
  privacy: 'consentPrivacy',
  publication: 'consentPublication',
} as const
const consentFieldFor = (key: DeclarationKey): (typeof CONSENT_FIELDS)[DeclarationKey] => CONSENT_FIELDS[key]

/**
 * The non-disclosure declaration has a blank for the name on the paper form;
 * `{name}` marks it. The backend fills it the same way for the PDF.
 */
const declarationText = (declaration: Declaration): string =>
  declaration.body.replace(
    '{name}',
    [form.value.firstName, form.value.lastName].filter(Boolean).join(' ') || '__________'
  )

/** The mandate is shown where the IBAN is entered, and again as a declaration */
const sepaMandateText = computed(
  () => declarations.value.find((d) => d.key === 'sepa')?.body ?? orgText('application.sepa.text')
)

const FACULTY_KEYS = ['mechanical', 'electrical', 'computerScience', 'business', 'design', 'other'] as const
const facultyOptions = computed(() =>
  FACULTY_KEYS.map((key) => ({ value: t(`application.faculties.${key}`), key }))
)

const form = ref({
  firstName: '',
  lastName: '',
  birthDate: '',
  faculty: '',
  facultyOther: '',
  studentId: '',
  street: '',
  houseNumber: '',
  postalCode: '',
  city: '',
  phoneMobile: '',
  phoneLandline: '',
  emailUniversity: '',
  emailPrivate: '',
  courseId: undefined as number | undefined,
  courseOther: '',
  degree: '',
  semester: undefined as number | undefined,
  fields: [] as number[],
  emergencyContactName: '',
  emergencyContactPhone: '',
  accountHolder: '',
  iban: '',
  bic: '',
  signaturePng: '',
  signedPlace: '',
  consentStatutes: false,
  consentSepa: false,
  consentNda: false,
  consentPrivacy: false,
  // Voluntary, unticked by default
  consentPublication: false,
  // Honeypot: hidden in the layout, only bots fill it in
  website: '',
})

const step = ref(0)
const submitting = ref(false)
/** Empty until the captcha is solved, or when none is configured */
const captchaToken = ref('')
const captchaRequired = ref(false)
const captcha = ref<{ reset: () => void } | null>(null)
const submittedTo = ref('')
const errors = ref<Record<string, string>>({})

const courseGroups = computed(() => groupCourses(metadata.value?.courses ?? []))

const isOtherFaculty = computed(() => form.value.faculty === t('application.faculties.other'))
// The language can be switched while filling in: the chosen faculty stays chosen
watch(facultyOptions, (now, before) => {
  form.value.faculty = translateChoice(form.value.faculty, before, now)
})

function requireFields(...names: Array<keyof typeof form.value>): boolean {
  const next: Record<string, string> = {}
  for (const name of names) {
    const value = form.value[name]
    if (typeof value === 'string' ? !value.trim() : value === undefined || value === null) {
      next[name] = t('application.errors.required')
    }
  }
  errors.value = next
  return Object.keys(next).length === 0
}

/** Shows the message on the first of these fields that looks like an address */
function plainNames(names: Array<'firstName' | 'lastName' | 'emergencyContactName' | 'accountHolder'>): boolean {
  const slashes = (name: string): boolean => name === 'emergencyContactName' || name === 'accountHolder'
  const bad = names.find((name) => !isPlainName(form.value[name].trim(), { slashes: slashes(name) }))
  if (bad) errors.value = { [bad]: t('application.errors.nameNoAddress') }
  return !bad
}

function validateStep(): boolean {
  if (step.value === 0) {
    if (
      !requireFields(
        'firstName',
        'lastName',
        'birthDate',
        'faculty',
        'studentId',
        'street',
        'houseNumber',
        'postalCode',
        'city',
        'phoneMobile',
        'emailPrivate',
        'emailUniversity'
      )
    ) {
      return false
    }
    if (!plainNames(['firstName', 'lastName'])) return false
    if (isOtherFaculty.value && !form.value.facultyOther.trim()) {
      errors.value = { facultyOther: t('application.errors.required') }
      return false
    }
    if (!isValidPhone(form.value.phoneMobile)) {
      errors.value = { phoneMobile: t('validation.phone.invalidFormat') }
      return false
    }
    if (form.value.phoneLandline && !isValidPhone(form.value.phoneLandline)) {
      errors.value = { phoneLandline: t('validation.phone.invalidFormat') }
      return false
    }
    if (!isValidEmail(form.value.emailPrivate)) {
      errors.value = { emailPrivate: t('validation.email.invalidFormat') }
      return false
    }
    if (!isValidEmail(form.value.emailUniversity)) {
      errors.value = { emailUniversity: t('validation.email.invalidFormat') }
      return false
    }
    return true
  }

  if (step.value === 1) {
    if (!plainNames(['emergencyContactName'])) return false
    // Optional, but name and phone only together
    const hasName = Boolean(form.value.emergencyContactName.trim())
    const hasPhone = Boolean(form.value.emergencyContactPhone.trim())
    if (hasName !== hasPhone) {
      errors.value = { [hasName ? 'emergencyContactPhone' : 'emergencyContactName']: t('application.errors.emergencyPair') }
      return false
    }
    if (hasPhone && !isValidPhone(form.value.emergencyContactPhone)) {
      errors.value = { emergencyContactPhone: t('validation.phone.invalidFormat') }
      return false
    }
    return true
  }

  if (step.value === 2) {
    if (!requireFields('accountHolder', 'iban', 'bic')) {
      return false
    }
    if (!plainNames(['accountHolder'])) return false
    const iban = validateIbanFormat(form.value.iban)
    if (!iban.valid) {
      errors.value = { iban: iban.error || t('validation.iban.invalid') }
      return false
    }
    return true
  }

  if (step.value === 3) {
    const missing: Record<string, string> = {}
    for (const consent of ['consentStatutes', 'consentSepa', 'consentNda', 'consentPrivacy'] as const) {
      if (!form.value[consent]) missing[consent] = t('application.errors.consentRequired')
    }
    if (!form.value.signaturePng) missing.signaturePng = t('application.errors.signatureRequired')
    if (!form.value.signedPlace.trim()) missing.signedPlace = t('application.errors.required')
    if (captchaRequired.value && !captchaToken.value) {
      missing.captchaToken = t('application.errors.captchaRequired')
    }
    errors.value = missing
    return Object.keys(missing).length === 0
  }

  errors.value = {}
  return true
}

function next(): void {
  if (validateStep()) step.value += 1
}

function back(): void {
  errors.value = {}
  step.value -= 1
}

async function submit(): Promise<void> {
  if (!validateStep() || submitting.value) return

  submitting.value = true
  try {
    const { facultyOther, faculty, ...rest } = form.value
    await $api('/membership-applications', {
      method: 'POST',
      body: {
        ...rest,
        faculty: isOtherFaculty.value ? facultyOther : faculty,
        phoneLandline: rest.phoneLandline || undefined,
        emergencyContactName: rest.emergencyContactName.trim() || undefined,
        emergencyContactPhone: rest.emergencyContactPhone.trim() || undefined,
        degree: rest.degree || undefined,
        courseId: rest.courseId || undefined,
        courseOther: rest.courseId === OTHER_COURSE ? rest.courseOther.trim() || undefined : undefined,
        captchaToken: captchaToken.value || undefined,
      },
    })
    submittedTo.value = form.value.emailPrivate
  } catch (err: unknown) {
    const { data, statusCode } = err as { data?: { errors?: Array<{ path: string; message: string }>; message?: string }; statusCode?: number }
    if (data?.errors?.length) {
      errors.value = Object.fromEntries(data.errors.map((e) => [e.path, e.message]))
    }
    notify.error(statusCode === 429 ? t('application.errors.tooMany') : data?.message || t('application.errors.submitFailed'))
  } finally {
    // The token was spent whatever the outcome; a retry needs a fresh one
    if (!submittedTo.value) captcha.value?.reset()
    submitting.value = false
  }
}
</script>

<template>
  <div class="mx-auto max-w-3xl p-4">
    <el-card v-if="submittedTo">
      <div class="space-y-3 text-center py-6">
        <el-icon :size="48" class="text-[--el-color-success]"><IconCheckCircle /></el-icon>
        <h1 class="text-2xl font-bold">{{ t('application.submitted.title') }}</h1>
        <i18n-t keypath="application.submitted.text" tag="p">
          <template #email><strong>{{ submittedTo }}</strong></template>
        </i18n-t>
        <p class="text-sm text-text-secondary">{{ t('application.submitted.spamHint') }}</p>
      </div>
    </el-card>

    <el-card v-else>
      <h1 class="flex items-center gap-2 text-2xl font-bold">
        <span class="flex items-center justify-center w-9 h-9 rounded-lg bg-brand text-brand-text">
          <i class="i-mdi-account-plus text-xl" />
        </span>
        {{ t('application.title') }}
      </h1>
      <p class="text-sm text-text-secondary mt-2">{{ orgText('application.intro') }}</p>

      <el-steps :active="step" align-center class="my-6">
        <el-step :title="t('application.steps.person')" />
        <el-step :title="t('application.steps.studies')" />
        <el-step :title="t('application.steps.sepa')" />
        <el-step :title="t('application.steps.declarations')" />
      </el-steps>

      <form class="space-y-4" novalidate @submit.prevent="step === 3 ? submit() : next()">
        <!-- Honeypot: hidden from people, filled in by bots -->
        <input
          v-model="form.website"
          type="text"
          name="website"
          tabindex="-1"
          autocomplete="off"
          aria-hidden="true"
          class="hidden"
        >

        <template v-if="step === 0">
          <div class="grid gap-4 md:grid-cols-2">
            <FormField :label="t('application.fields.firstName')" :error="errors.firstName">
              <el-input v-model="form.firstName" autocomplete="given-name" />
            </FormField>
            <FormField :label="t('application.fields.lastName')" :error="errors.lastName">
              <el-input v-model="form.lastName" autocomplete="family-name" />
            </FormField>
            <FormField :label="t('application.fields.birthDate')" :error="errors.birthDate">
              <el-date-picker v-model="form.birthDate" type="date" value-format="YYYY-MM-DD" class="w-full" />
            </FormField>
            <FormField :label="t('application.fields.studentId')" :error="errors.studentId">
              <el-input v-model="form.studentId" />
            </FormField>
            <FormField :label="t('application.fields.faculty')" :error="errors.faculty">
              <el-select v-model="form.faculty" class="w-full">
                <el-option v-for="o in facultyOptions" :key="o.key" :label="o.value" :value="o.value" />
              </el-select>
            </FormField>
            <FormField v-if="isOtherFaculty" :label="t('application.fields.facultyOther')" :error="errors.facultyOther">
              <el-input v-model="form.facultyOther" />
            </FormField>
            <FormField :label="t('application.fields.street')" :error="errors.street">
              <el-input v-model="form.street" autocomplete="address-line1" />
            </FormField>
            <FormField :label="t('application.fields.houseNumber')" :error="errors.houseNumber">
              <el-input v-model="form.houseNumber" autocomplete="address-line2" />
            </FormField>
            <FormField :label="t('application.fields.postalCode')" :error="errors.postalCode">
              <el-input v-model="form.postalCode" autocomplete="postal-code" />
            </FormField>
            <FormField :label="t('application.fields.city')" :error="errors.city">
              <el-input v-model="form.city" autocomplete="address-level2" />
            </FormField>
            <FormField :label="t('application.fields.phoneMobile')" :error="errors.phoneMobile">
              <el-input v-model="form.phoneMobile" autocomplete="tel" placeholder="+49…" />
            </FormField>
            <FormField :label="t('application.fields.phoneLandline')" :error="errors.phoneLandline">
              <el-input v-model="form.phoneLandline" placeholder="+49…" />
            </FormField>
            <FormField :label="t('application.fields.emailPrivate')" :error="errors.emailPrivate">
              <el-input v-model="form.emailPrivate" type="email" autocomplete="email" />
            </FormField>
            <FormField :label="t('application.fields.emailUniversity')" :error="errors.emailUniversity">
              <el-input v-model="form.emailUniversity" type="email" />
            </FormField>
          </div>
        </template>

        <template v-else-if="step === 1">
          <div class="grid gap-4 md:grid-cols-2">
            <FormField :label="t('application.fields.course')">
              <el-select v-model="form.courseId" class="w-full" filterable clearable>
                <el-option-group v-for="g in courseGroups" :key="g.university" :label="g.university || t('application.courseOtherGroup')">
                  <el-option v-for="c in g.courses" :key="c.id" :label="c.name" :value="c.id" />
                </el-option-group>
                <el-option :label="t('application.courseOther')" :value="OTHER_COURSE" />
              </el-select>
            </FormField>
            <FormField v-if="form.courseId === OTHER_COURSE" :label="t('application.fields.courseOther')" :error="errors.courseOther">
              <el-input v-model="form.courseOther" maxlength="255" />
            </FormField>
            <FormField :label="t('application.fields.degree')">
              <el-input v-model="form.degree" />
            </FormField>
            <FormField :label="t('application.fields.semester')">
              <el-input-number v-model="form.semester" :min="1" :max="30" class="w-full" />
            </FormField>
          </div>
          <!-- wrap=false: a group of checkboxes, each with its own label -->
          <FormField :label="t('application.fields.interests')" :wrap="false">
            <el-checkbox-group v-model="form.fields" :aria-label="t('application.fields.interests')">
              <el-checkbox v-for="f in metadata?.fields || []" :key="f.id" :value="f.id" :label="f.name" />
            </el-checkbox-group>
          </FormField>
          <div class="grid gap-4 md:grid-cols-2">
            <FormField
              :label="t('application.fields.emergencyContactName')"
              :hint="t('application.emergencyHint')"
              :error="errors.emergencyContactName"
            >
              <el-input v-model="form.emergencyContactName" />
            </FormField>
            <FormField :label="t('application.fields.emergencyContactPhone')" :error="errors.emergencyContactPhone">
              <el-input v-model="form.emergencyContactPhone" placeholder="+49…" />
            </FormField>
          </div>
        </template>

        <template v-else-if="step === 2">
          <h2 class="text-lg font-semibold">{{ t('application.sepa.title') }}</h2>
          <!-- Same wording as the declaration further on, from one source -->
          <p class="text-sm whitespace-pre-line text-justify">{{ sepaMandateText }}</p>
          <p class="text-sm text-text-secondary">
            {{ orgText('application.sepa.recipient') }}<template v-if="settings.creditorId"> · {{ orgText('application.sepa.creditorId') }}</template>
          </p>
          <div class="grid gap-4 md:grid-cols-2">
            <FormField :label="t('application.fields.accountHolder')" :error="errors.accountHolder">
              <el-input v-model="form.accountHolder" />
            </FormField>
            <FormField :label="t('application.fields.iban')" :error="errors.iban">
              <el-input v-model="form.iban" placeholder="DE…" />
            </FormField>
            <FormField :label="t('application.fields.bic')" :error="errors.bic">
              <el-input v-model="form.bic" />
            </FormField>
          </div>
        </template>

        <template v-else>
          <div class="space-y-6">
            <p class="text-sm text-text-secondary">{{ t('application.consents.intro') }}</p>

            <!--
              Wording and order come from the backend, which is also what the
              application PDF prints - the applicant confirms exactly the text
              that later serves as evidence.
            -->
            <div
              v-for="declaration in declarations"
              :key="declaration.key"
              class="border border-border rounded p-4 space-y-3"
            >
              <h3 class="font-semibold">{{ declaration.title }}</h3>
              <!-- Collapsed so the form stays short; the full text is one click away -->
              <details class="text-sm">
                <summary class="cursor-pointer underline">{{ t('application.consents.showText') }}</summary>
                <p class="mt-2 whitespace-pre-line text-justify">{{ declarationText(declaration) }}</p>
              </details>
              <FormField :error="errors[consentFieldFor(declaration.key)]">
                <small v-if="declaration.optional" class="text-text-secondary">{{ t('application.consents.optional') }}</small>
                <el-checkbox v-model="form[consentFieldFor(declaration.key)]">
                  <span class="whitespace-normal">{{ declaration.confirmation }}</span>
                </el-checkbox>
              </FormField>
              <a
                v-if="declaration.key === 'statutes' && statutesUrl"
                class="underline text-sm"
                :href="statutesUrl"
                target="_blank"
                rel="noopener"
              >
                {{ t('common.legal.statutes') }}
              </a>
              <a
                v-if="declaration.key === 'privacy' && privacyUrl"
                class="underline text-sm"
                :href="privacyUrl"
                target="_blank"
                rel="noopener"
              >
                {{ t('common.legal.privacy') }}
              </a>
            </div>

            <div class="grid gap-4 md:grid-cols-2">
              <FormField :label="t('application.fields.signedPlace')" :error="errors.signedPlace">
                <el-input v-model="form.signedPlace" />
              </FormField>
            </div>
            <!-- wrap=false: inside a label, a click on the canvas would
                 activate the pad's clear button -->
            <FormField :label="t('application.signature.label')" :error="errors.signaturePng" :wrap="false">
              <FormSignaturePad v-model="form.signaturePng" />
            </FormField>
          </div>
        </template>

        <div v-if="step === 3" class="pt-2 space-y-1">
          <FormCaptcha
            ref="captcha"
            @update:token="captchaToken = $event"
            @update:required="captchaRequired = $event"
          />
          <small v-if="errors.captchaToken" class="text-[--el-color-danger]">{{ errors.captchaToken }}</small>
        </div>

        <div class="flex justify-between pt-2">
          <el-button plain :disabled="step === 0 || submitting" @click="back">
            {{ t('application.actions.back') }}
          </el-button>
          <el-button v-if="step < 3" type="primary" native-type="submit">
            {{ t('application.actions.next') }}
          </el-button>
          <el-button v-else type="primary" native-type="submit" :loading="submitting">
            {{ t('application.actions.submit') }}
          </el-button>
        </div>
      </form>
    </el-card>
  </div>
</template>
