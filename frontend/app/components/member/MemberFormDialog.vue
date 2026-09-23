<template>
  <el-dialog
    v-model="visible"
    :title="mode === 'create' ? t('members.form.title.create') : t('members.form.title.edit')"
    class="w-full max-w-3xl m-4"
  >
    <div v-if="mode === 'create' || member" class="space-y-6">
      <!-- Personal Info -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.personalInfo') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.membershipNumber') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.membershipNumber"
              :placeholder="mode === 'create' ? t('members.form.membershipNumber.placeholderAuto') : t('members.form.membershipNumber.placeholderExample')"
              class="w-full"
              :class="{ 'is-error': errors.membershipNumber }"
            />
            <small v-if="errors.membershipNumber" class="text-[--el-color-danger]">{{ errors.membershipNumber }}</small>
            <small v-else-if="mode === 'create'" class="text-text-muted">{{ t('members.form.membershipNumber.hint') }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.firstName') }} *</label>
            <el-input
              v-model="form.firstName"
              :placeholder="t('members.fields.firstName')"
              class="w-full"
              :class="{ 'is-error': errors.firstName }"
            />
            <small v-if="errors.firstName" class="text-[--el-color-danger]">{{ errors.firstName }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.lastName') }} *</label>
            <el-input
              v-model="form.lastName"
              :placeholder="t('members.fields.lastName')"
              class="w-full"
              :class="{ 'is-error': errors.lastName }"
            />
            <small v-if="errors.lastName" class="text-[--el-color-danger]">{{ errors.lastName }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.birthDate') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.birthDate"
              type="date"
              class="w-full"
              :class="{ 'is-error': errors.birthDate }"
            />
            <small v-if="errors.birthDate" class="text-[--el-color-danger]">{{ errors.birthDate }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.faculty') }}{{ isStudent ? ' *' : '' }}</label>
            <el-input
              v-model="form.faculty"
              :placeholder="t('members.fields.faculty')"
              class="w-full"
              :class="{ 'is-error': errors.faculty }"
            />
            <small v-if="errors.faculty" class="text-[--el-color-danger]">{{ errors.faculty }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.studentId') }}{{ isStudent ? ' *' : '' }}</label>
            <el-input
              v-model="form.studentId"
              :placeholder="t('members.fields.studentId')"
              class="w-full"
              :class="{ 'is-error': errors.studentId }"
            />
            <small v-if="errors.studentId" class="text-[--el-color-danger]">{{ errors.studentId }}</small>
          </div>
        </div>
      </div>

      <!-- Address -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.address') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div class="col-span-2">
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.street') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.street"
              :placeholder="t('members.fields.street')"
              class="w-full"
              :class="{ 'is-error': errors.street }"
            />
            <small v-if="errors.street" class="text-[--el-color-danger]">{{ errors.street }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.houseNumber') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.houseNumber"
              :placeholder="t('members.fields.houseNumber')"
              class="w-full"
              :class="{ 'is-error': errors.houseNumber }"
            />
            <small v-if="errors.houseNumber" class="text-[--el-color-danger]">{{ errors.houseNumber }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.postalCode') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.postalCode"
              :placeholder="t('members.fields.postalCode')"
              class="w-full"
              :class="{ 'is-error': errors.postalCode }"
            />
            <small v-if="errors.postalCode" class="text-[--el-color-danger]">{{ errors.postalCode }}</small>
          </div>
          <div class="col-span-2">
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.city') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.city"
              :placeholder="t('members.fields.city')"
              class="w-full"
              :class="{ 'is-error': errors.city }"
            />
            <small v-if="errors.city" class="text-[--el-color-danger]">{{ errors.city }}</small>
          </div>
        </div>
      </div>

      <!-- Contact -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.contact') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.phoneLandline') }}</label>
            <div class="flex gap-2">
              <el-input
                v-model="form.phoneLandline"
                placeholder="+49 123 456789"
                class="w-full"
                :class="{ 'is-error': errors.phoneLandline }"
                @input="validatePhoneOnBlur('phoneLandline')"
                @blur="validatePhoneOnBlur('phoneLandline')"
              />
              <el-button
                v-if="phoneSuggestions.phoneLandline"
                type="info"
                text
                :icon="IconLightbulb"
                :title="t('members.form.phoneSuggestion', { suggestion: phoneSuggestions.phoneLandline })"
                @click="applyPhoneSuggestion('phoneLandline')"
              />
            </div>
            <small v-if="errors.phoneLandline" class="text-[--el-color-danger]">{{ errors.phoneLandline }}</small>
            <small v-else-if="phoneSuggestions.phoneLandline" class="text-blue-600 dark:text-blue-400">
              {{ t('members.form.phoneSuggestion', { suggestion: phoneSuggestions.phoneLandline }) }}
            </small>
            <small v-else-if="mode === 'create'" class="text-text-muted">{{ t('members.form.phoneHint.createLandline') }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.phoneMobile') }}</label>
            <div class="flex gap-2">
              <el-input
                v-model="form.phoneMobile"
                placeholder="+49 123 456789"
                class="w-full"
                :class="{ 'is-error': errors.phoneMobile }"
                @input="validatePhoneOnBlur('phoneMobile')"
                @blur="validatePhoneOnBlur('phoneMobile')"
              />
              <el-button
                v-if="phoneSuggestions.phoneMobile"
                type="info"
                text
                :icon="IconLightbulb"
                :title="t('members.form.phoneSuggestion', { suggestion: phoneSuggestions.phoneMobile })"
                @click="applyPhoneSuggestion('phoneMobile')"
              />
            </div>
            <small v-if="errors.phoneMobile" class="text-[--el-color-danger]">{{ errors.phoneMobile }}</small>
            <small v-else-if="phoneSuggestions.phoneMobile" class="text-blue-600 dark:text-blue-400">
              {{ t('members.form.phoneSuggestion', { suggestion: phoneSuggestions.phoneMobile }) }}
            </small>
            <small v-else-if="mode === 'create'" class="text-text-muted">{{ t('members.form.phoneHint.createMobile') }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.emailUniversity') }}{{ isStudent ? ' *' : '' }}</label>
            <el-input
              v-model="form.emailUniversity"
              type="email"
              :placeholder="t('members.fields.emailUniversity')"
              class="w-full"
              :class="{ 'is-error': errors.emailUniversity }"
              @blur="validateEmailOnBlur('emailUniversity')"
            />
            <small v-if="errors.emailUniversity" class="text-[--el-color-danger]">{{ errors.emailUniversity }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.emailPrivate') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.emailPrivate"
              type="email"
              :placeholder="t('members.fields.emailPrivate')"
              class="w-full"
              :class="{ 'is-error': errors.emailPrivate }"
              @blur="validateEmailOnBlur('emailPrivate')"
            />
            <small v-if="errors.emailPrivate" class="text-[--el-color-danger]">{{ errors.emailPrivate }}</small>
          </div>
        </div>
      </div>

      <!-- Membership -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.membership') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.membershipType') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-select
              v-model="form.membershipType"
              :placeholder="t('members.form.membershipType.placeholder')"
              class="w-full"
              :class="{ 'is-error': errors.membershipType }"
            >
              <el-option
                v-for="option in membershipTypeOptions"
                :key="option.value"
                :label="option.label"
                :value="option.value"
              />
            </el-select>
            <small v-if="errors.membershipType" class="text-[--el-color-danger]">{{ errors.membershipType }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.membershipStartDate') }} *</label>
            <el-input
              v-model="form.membershipStartDate"
              type="date"
              class="w-full"
              :class="{ 'is-error': errors.membershipStartDate }"
            />
            <small v-if="errors.membershipStartDate" class="text-[--el-color-danger]">{{ errors.membershipStartDate }}</small>
          </div>
          <div v-if="mode === 'edit'">
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.membershipEndDate') }}</label>
            <el-input
              v-model="form.membershipEndDate"
              type="date"
              class="w-full"
            />
          </div>
        </div>
        <div class="flex gap-6 mt-4">
          <div class="flex items-center gap-2">
            <el-checkbox
              id="honorary"
              v-model="form.isHonoraryMember"
            />
            <label for="honorary" class="text-sm font-semibold cursor-pointer">{{ t('members.fields.isHonoraryMember') }}</label>
          </div>
          <div class="flex items-center gap-2">
            <el-checkbox
              :id="mode === 'create' ? 'payment' : 'edit-payment'"
              v-model="form.payment"
            />
            <label :for="mode === 'create' ? 'payment' : 'edit-payment'" class="text-sm font-semibold cursor-pointer">{{ t('members.fields.payment') }}</label>
          </div>
        </div>
      </div>

      <!-- Application -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.application') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.applicationSignaturePlace') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.applicationSignaturePlace"
              :placeholder="t('members.fields.applicationSignaturePlace')"
              class="w-full"
              :class="{ 'is-error': errors.applicationSignaturePlace }"
            />
            <small v-if="errors.applicationSignaturePlace" class="text-[--el-color-danger]">{{ errors.applicationSignaturePlace }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.applicationSignatureDate') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.applicationSignatureDate"
              type="date"
              class="w-full"
              :class="{ 'is-error': errors.applicationSignatureDate }"
            />
            <small v-if="errors.applicationSignatureDate" class="text-[--el-color-danger]">{{ errors.applicationSignatureDate }}</small>
          </div>
        </div>
      </div>

      <!-- Banking -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.banking') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div class="col-span-2">
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.accountHolder') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.accountHolder"
              :placeholder="t('members.fields.accountHolder')"
              class="w-full"
              :class="{ 'is-error': errors.accountHolder }"
            />
            <small v-if="errors.accountHolder" class="text-[--el-color-danger]">{{ errors.accountHolder }}</small>
          </div>
          <div class="col-span-2">
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.iban') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.iban"
              :placeholder="t('members.form.iban.placeholder')"
              class="w-full"
              :class="{ 'is-error': errors.iban }"
              @input="validateIbanOnBlur"
              @blur="validateIbanOnBlur"
            />
            <small v-if="errors.iban" class="text-[--el-color-danger]">{{ errors.iban }}</small>
            <small v-else-if="mode === 'edit' && member?.ibanMasked" class="text-text-muted">
              {{ t('members.form.iban.stored', { iban: member.ibanMasked }) }}
            </small>
            <el-checkbox
              v-if="mode === 'edit' && member?.ibanMasked"
              v-model="removeBankDetails"
              class="mt-1"
              :label="t('members.form.iban.remove')"
            />
          </div>
          <div class="col-span-2">
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.bic') }}{{ mode === 'create' ? ' *' : '' }}</label>
            <el-input
              v-model="form.bic"
              :placeholder="t('members.form.bic.placeholder')"
              class="w-full"
              :class="{ 'is-error': errors.bic }"
            />
            <small v-if="errors.bic" class="text-[--el-color-danger]">{{ errors.bic }}</small>
          </div>
        </div>
      </div>

      <!-- Application Fields (create only) -->
      <div v-if="mode === 'create'">
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.applicationDetails') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.courseId') }}{{ isStudent ? ' *' : '' }}</label>
            <el-select
              v-model="form.courseId"
              :placeholder="t('members.form.course.placeholder')"
              class="w-full"
              :class="{ 'is-error': errors.courseId }"
            >
              <el-option
                v-for="course in courses"
                :key="course.id"
                :label="course.name"
                :value="course.id"
              />
            </el-select>
            <small v-if="errors.courseId" class="text-[--el-color-danger]">{{ errors.courseId }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.degree') }}{{ isStudent ? ' *' : '' }}</label>
            <el-input
              v-model="form.degree"
              :placeholder="t('members.form.degree.placeholder')"
              class="w-full"
              :class="{ 'is-error': errors.degree }"
            />
            <small v-if="errors.degree" class="text-[--el-color-danger]">{{ errors.degree }}</small>
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.semester') }}</label>
            <el-input-number
              v-model="form.semester"
              placeholder="0"
              class="w-full"
            />
          </div>
          <div>
            <label class="block text-sm font-semibold mb-2">{{ t('members.fields.fieldsMultiselect') }}{{ isStudent ? ' *' : '' }}</label>
            <el-select
              v-model="form.fields"
              multiple
              :placeholder="t('members.form.fieldsMultiselect.placeholder')"
              class="w-full"
            >
              <el-option
                v-for="field in fields"
                :key="field.id"
                :label="field.name"
                :value="field.id"
              />
            </el-select>
          </div>
        </div>
      </div>

      <!-- Status Flags (create only) -->
      <div v-if="mode === 'create'">
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.memberStatus') }}</h3>
        <div class="space-y-3">
          <div class="flex items-center gap-3">
            <el-checkbox
              id="messaged"
              v-model="form.messaged"
            />
            <label for="messaged">{{ t('members.fields.messaged') }}</label>
          </div>
          <div class="flex items-center gap-3">
            <el-checkbox
              id="talkedTo"
              v-model="form.talkedTo"
            />
            <label for="talkedTo">{{ t('members.fields.talkedTo') }}</label>
          </div>
          <div class="flex items-center gap-3">
            <el-checkbox
              id="briefedAboutClub"
              v-model="form.briefedAboutClub"
            />
            <label for="briefedAboutClub">{{ t('members.fields.briefedAboutClub') }}</label>
          </div>
          <div class="flex items-center gap-3">
            <el-checkbox
              id="briefedAboutSecurity"
              v-model="form.briefedAboutSecurity"
            />
            <label for="briefedAboutSecurity">{{ t('members.fields.briefedAboutSecurity') }}</label>
          </div>
        </div>
      </div>

      <!-- Notes -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.notes') }}</h3>
        <el-input
          v-model="form.notes"
          type="textarea"
          :placeholder="t('members.form.notes.placeholder')"
          :rows="4"
          class="w-full"
        />
      </div>
    </div>

    <template #footer>
      <el-button plain :icon="IconTimes" @click="visible = false">
        {{ t('common.actions.cancel') }}
      </el-button>
      <el-button type="primary" :icon="IconCheck" :loading="loading" :disabled="!isFormValid" @click="handleSubmit">
        {{ mode === 'create' ? t('common.actions.create') : t('common.actions.save') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import type { Member, MemberCreate, MemberUpdate } from '~/types/member'

const { t } = useI18n()
const { isValidEmail, isValidPhone, suggestPhoneNumber, validateIbanFormat } = useFormValidation()

type Props = {
  visible?: boolean
  mode: 'create' | 'edit'
  member?: Member | null
  loading?: boolean
}

type Emits = {
  (e: 'update:visible', value: boolean): void
  (e: 'save', data: MemberCreate | MemberUpdate): void
}

const props = withDefaults(defineProps<Props>(), {
  visible: false,
  member: null,
  loading: false,
})
const emit = defineEmits<Emits>()
const { $api } = useNuxtApp()
const coursesAndFieldsStore = useCoursesAndFieldsStore()
const logger = useLogger('MemberFormDialog')

// Editing: an empty IBAN field means "keep what is stored", so removing a
// bank account needs its own switch
const removeBankDetails = ref(false)


const membershipTypeOptions = computed(() => [
  { label: t('members.form.membershipType.options.regular'), value: 'regular' },
  { label: t('members.form.membershipType.options.supporting'), value: 'supporting' },
])

const visible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value),
})

// Use computed to always get the latest courses and fields from store
const courses = computed(() => coursesAndFieldsStore.courses)
const fields = computed(() => coursesAndFieldsStore.fields)

// Student-specific fields (faculty, student ID, course, degree, fields, university
// email) are only mandatory when creating a regular (student) member. Supporting/
// honorary members - e.g. professors - often have none of these, and editing an
// existing member never enforces these as required.
const isStudent = computed(() => props.mode === 'create' && form.membershipType === 'regular')

const form = reactive<any>({
  membershipNumber: '',
  firstName: '',
  lastName: '',
  birthDate: null,
  faculty: '',
  studentId: '',
  street: '',
  houseNumber: '',
  postalCode: '',
  city: '',
  phoneLandline: '',
  phoneMobile: '',
  emailUniversity: '',
  emailPrivate: '',
  membershipType: 'regular',
  isHonoraryMember: false,
  payment: true,
  membershipStartDate: props.mode === 'create' ? new Date().toISOString().split('T')[0] : '',
  membershipEndDate: null,
  applicationSignaturePlace: '',
  applicationSignatureDate: props.mode === 'create' ? new Date().toISOString().split('T')[0] : null,
  accountHolder: '',
  iban: '',
  bic: '',
  notes: '',
  courseId: null,
  degree: '',
  semester: null,
  messaged: false,
  talkedTo: false,
  briefedAboutClub: false,
  briefedAboutSecurity: false,
  fields: [],
})

const errors = reactive<Record<string, string>>({})

const phoneSuggestions = reactive<Record<string, string | null>>({
  phoneLandline: null,
  phoneMobile: null,
})

// Create mode: fetch next membership number and courses/fields when dialog opens
watch(visible, async (isVisible) => {
  if (props.mode !== 'create' || !isVisible) return

  try {
    const numberResult = await $api('/members/next-number')
    if (numberResult?.nextMembershipNumber) {
      form.membershipNumber = numberResult.nextMembershipNumber
    }

    // Load courses and fields if not already loaded
    if (coursesAndFieldsStore.courses.length === 0 || coursesAndFieldsStore.fields.length === 0) {
      await coursesAndFieldsStore.fetchFieldsAndCourses()
    }
  } catch (err) {
    logger.error('Failed to fetch courses and fields', err)
  }
})

// Edit mode: initialize form whenever the member to edit changes
watch(
  () => props.member,
  (newMember) => {
    if (props.mode !== 'edit' || !newMember) return

    form.membershipNumber = newMember.membershipNumber || ''
    form.firstName = newMember.firstName
    form.lastName = newMember.lastName
    form.birthDate = newMember.birthDate || null
    form.faculty = newMember.faculty || ''
    form.studentId = newMember.studentId || ''
    form.street = newMember.street || ''
    form.houseNumber = newMember.houseNumber || ''
    form.postalCode = newMember.postalCode || ''
    form.city = newMember.city || ''
    form.phoneLandline = newMember.phoneLandline || ''
    form.phoneMobile = newMember.phoneMobile || ''
    form.emailUniversity = newMember.emailUniversity || ''
    form.emailPrivate = newMember.emailPrivate || ''
    form.membershipType = newMember.membershipType
    form.isHonoraryMember = newMember.isHonoraryMember
    form.payment = newMember.payment ?? true
    form.membershipStartDate = newMember.membershipStartDate
    form.membershipEndDate = newMember.membershipEndDate || null
    form.applicationSignaturePlace = newMember.applicationSignaturePlace || ''
    form.applicationSignatureDate = newMember.applicationSignatureDate || null
    form.accountHolder = newMember.accountHolder || ''
    // The API only returns the masked IBAN, so the field starts empty and
    // an untouched form must not overwrite what is stored
    form.iban = ''
    form.bic = newMember.bic || ''
    removeBankDetails.value = false
    form.notes = newMember.notes || ''
  },
  { immediate: true }
)

// Computed property to check if form is valid in real-time
const isFormValid = computed(() => {
  if (props.mode === 'create') {
    // Mandatory Personal Info fields
    if (!form.membershipNumber?.trim() || !form.firstName?.trim() || !form.lastName?.trim() || !form.birthDate) {
      return false
    }
    if (isStudent.value && (!form.faculty?.trim() || !form.studentId?.trim())) {
      return false
    }

    // Mandatory Address fields
    if (!form.street?.trim() || !form.houseNumber?.trim() || !form.postalCode?.trim() || !form.city?.trim()) {
      return false
    }

    // Mandatory Contact fields: at least one phone, and (for students) a university email
    if (!form.phoneMobile?.trim() && !form.phoneLandline?.trim()) {
      return false
    }
    if (!form.emailUniversity?.trim() && !form.emailPrivate?.trim()) {
      return false
    }
    if (isStudent.value && !form.emailUniversity?.trim()) {
      return false
    }

    // Mandatory Membership fields (honorary and payment are optional)
    if (!form.membershipType || !form.membershipStartDate) {
      return false
    }

    // Mandatory Application fields
    if (!form.applicationSignaturePlace?.trim() || !form.applicationSignatureDate) {
      return false
    }

    // Mandatory Banking fields
    if (!form.accountHolder?.trim() || !form.iban?.trim() || !form.bic?.trim()) {
      return false
    }

    // Validate IBAN format
    if (!validateIbanFormat(form.iban).valid) {
      return false
    }

    // Mandatory Application Details fields (semester is optional, only required for students)
    if (isStudent.value && (!form.courseId || !form.degree?.trim() || !form.fields?.length)) {
      return false
    }
  } else {
    // Editing only requires the core identity/membership fields; everything else is optional.
    if (!form.firstName?.trim() || !form.lastName?.trim() || !form.membershipStartDate) {
      return false
    }
    // Validate IBAN format if provided
    if (form.iban?.trim() && !validateIbanFormat(form.iban).valid) {
      return false
    }
  }

  // Validate email formats if provided
  if (form.emailUniversity && !isValidEmail(form.emailUniversity)) {
    return false
  }
  if (form.emailPrivate && !isValidEmail(form.emailPrivate)) {
    return false
  }

  // Validate phone formats if provided
  if (form.phoneLandline && !isValidPhone(form.phoneLandline)) {
    return false
  }
  if (form.phoneMobile && !isValidPhone(form.phoneMobile)) {
    return false
  }

  return true
})

const validateForm = (): boolean => {
  if (props.mode === 'create') {
    // Reset all errors
    Object.keys(errors).forEach(key => {
      errors[key] = ''
    })

    // Personal Information
    if (!form.membershipNumber?.trim()) {
      errors.membershipNumber = t('validation.required', { field: t('members.fields.membershipNumber') })
    }
    if (!form.firstName?.trim()) {
      errors.firstName = t('validation.required', { field: t('members.fields.firstName') })
    }
    if (!form.lastName?.trim()) {
      errors.lastName = t('validation.required', { field: t('members.fields.lastName') })
    }
    if (!form.birthDate) {
      errors.birthDate = t('validation.required', { field: t('members.fields.birthDate') })
    }
    if (isStudent.value && !form.faculty?.trim()) {
      errors.faculty = t('validation.required', { field: t('members.fields.faculty') })
    }
    if (isStudent.value && !form.studentId?.trim()) {
      errors.studentId = t('validation.required', { field: t('members.fields.studentId') })
    }

    // Address
    if (!form.street?.trim()) {
      errors.street = t('validation.required', { field: t('members.fields.street') })
    }
    if (!form.houseNumber?.trim()) {
      errors.houseNumber = t('validation.required', { field: t('members.fields.houseNumber') })
    }
    if (!form.postalCode?.trim()) {
      errors.postalCode = t('validation.required', { field: t('members.fields.postalCode') })
    }
    if (!form.city?.trim()) {
      errors.city = t('validation.required', { field: t('members.fields.city') })
    }

    // Contact
    if (!form.phoneMobile?.trim() && !form.phoneLandline?.trim()) {
      errors.phoneMobile = t('members.form.errors.atLeastOnePhoneRequired')
    } else if (form.phoneMobile && !isValidPhone(form.phoneMobile)) {
      errors.phoneMobile = t('members.form.errors.invalidPhoneFormat')
    }

    if (!form.emailUniversity?.trim() && !form.emailPrivate?.trim()) {
      errors.emailUniversity = t('members.form.errors.atLeastOneEmailRequired')
    } else if (isStudent.value && !form.emailUniversity?.trim()) {
      errors.emailUniversity = t('members.form.errors.universityEmailRequiredForStudents')
    }
    if (form.emailUniversity && !isValidEmail(form.emailUniversity)) {
      errors.emailUniversity = t('members.form.errors.invalidEmail')
    }
    if (form.emailPrivate && !isValidEmail(form.emailPrivate)) {
      errors.emailPrivate = t('members.form.errors.invalidEmail')
    }

    if (form.phoneLandline && !isValidPhone(form.phoneLandline)) {
      errors.phoneLandline = t('members.form.errors.invalidPhoneFormat')
    }

    // Membership
    if (!form.membershipType) {
      errors.membershipType = t('validation.required', { field: t('members.fields.membershipType') })
    }
    if (!form.membershipStartDate) {
      errors.membershipStartDate = t('validation.required', { field: t('members.fields.membershipStartDate') })
    }

    // Application
    if (!form.applicationSignaturePlace?.trim()) {
      errors.applicationSignaturePlace = t('validation.required', { field: t('members.fields.applicationSignaturePlace') })
    }
    if (!form.applicationSignatureDate) {
      errors.applicationSignatureDate = t('validation.required', { field: t('members.fields.applicationSignatureDate') })
    }

    // Banking
    if (!form.accountHolder?.trim()) {
      errors.accountHolder = t('validation.required', { field: t('members.fields.accountHolder') })
    }
    const ibanResult = validateIbanFormat(form.iban)
    errors.iban = ibanResult.valid ? '' : (ibanResult.error ?? t('validation.iban.invalid'))
    if (!form.bic?.trim()) {
      errors.bic = t('validation.required', { field: t('members.fields.bic') })
    }

    // Application Details (only required for student/regular members)
    if (isStudent.value && !form.courseId) {
      errors.courseId = t('validation.required', { field: t('members.fields.courseId') })
    }
    if (isStudent.value && !form.degree?.trim()) {
      errors.degree = t('validation.required', { field: t('members.fields.degree') })
    }
  } else {
    errors.firstName = ''
    errors.lastName = ''
    errors.emailUniversity = ''
    errors.emailPrivate = ''
    errors.membershipStartDate = ''
    errors.iban = ''

    if (!form.firstName?.trim()) {
      errors.firstName = t('validation.required', { field: t('members.fields.firstName') })
    }

    if (!form.lastName?.trim()) {
      errors.lastName = t('validation.required', { field: t('members.fields.lastName') })
    }

    if (!form.membershipStartDate) {
      errors.membershipStartDate = t('validation.required', { field: t('members.fields.membershipStartDate') })
    }

    if (form.emailUniversity && !isValidEmail(form.emailUniversity)) {
      errors.emailUniversity = t('members.form.errors.invalidEmail')
    }

    if (form.emailPrivate && !isValidEmail(form.emailPrivate)) {
      errors.emailPrivate = t('members.form.errors.invalidEmail')
    }

    if (form.iban?.trim()) {
      const ibanResult = validateIbanFormat(form.iban)
      if (!ibanResult.valid) {
        errors.iban = ibanResult.error ?? t('validation.iban.invalid')
      }
    }
  }

  return Object.values(errors).every((e) => !e)
}

// Blur validation handlers for real-time feedback
const validateEmailOnBlur = (fieldName: 'emailUniversity' | 'emailPrivate'): void => {
  const email = form[fieldName]
  if (!email?.trim()) {
    errors[fieldName] = ''
  } else if (!isValidEmail(email)) {
    errors[fieldName] = t('validation.email.invalidFormat')
  } else {
    errors[fieldName] = ''
  }
}

const validatePhoneOnBlur = (fieldName: 'phoneMobile' | 'phoneLandline'): void => {
  const phone = form[fieldName]
  if (!phone?.trim()) {
    errors[fieldName] = ''
    phoneSuggestions[fieldName] = null
  } else if (!isValidPhone(phone)) {
    errors[fieldName] = t('members.form.errors.invalidPhoneFormat')
    phoneSuggestions[fieldName] = suggestPhoneNumber(phone)
  } else {
    errors[fieldName] = ''
    phoneSuggestions[fieldName] = null
  }
}

const validateIbanOnBlur = (): void => {
  if (!form.iban?.trim()) {
    errors.iban = ''
  } else {
    const ibanResult = validateIbanFormat(form.iban)
    errors.iban = ibanResult.valid ? '' : (ibanResult.error ?? t('validation.iban.invalid'))
  }
}

/**
 * Apply phone number suggestion
 */
const applyPhoneSuggestion = (fieldName: 'phoneMobile' | 'phoneLandline'): void => {
  const suggestion = phoneSuggestions[fieldName]
  if (suggestion) {
    form[fieldName] = suggestion
    errors[fieldName] = ''
    phoneSuggestions[fieldName] = null
  }
}

const handleSubmit = (): void => {
  if (!validateForm()) return

  if (props.mode === 'create') {
    const data: MemberCreate = {
      membershipNumber: form.membershipNumber || null,
      firstName: form.firstName,
      lastName: form.lastName,
      birthDate: form.birthDate || null,
      faculty: form.faculty || null,
      studentId: form.studentId || null,
      street: form.street || null,
      houseNumber: form.houseNumber || null,
      postalCode: form.postalCode || null,
      city: form.city || null,
      phoneLandline: form.phoneLandline || null,
      phoneMobile: form.phoneMobile || null,
      emailUniversity: form.emailUniversity || null,
      emailPrivate: form.emailPrivate || null,
      membershipType: form.membershipType,
      isHonoraryMember: form.isHonoraryMember,
      payment: form.payment,
      membershipStartDate: form.membershipStartDate,
      applicationSignaturePlace: form.applicationSignaturePlace || null,
      applicationSignatureDate: form.applicationSignatureDate || null,
      accountHolder: form.accountHolder || null,
      iban: form.iban || null,
      bic: form.bic || null,
      notes: form.notes || null,
      courseId: form.courseId || null,
      degree: form.degree || null,
      semester: typeof form.semester === 'number' ? form.semester : undefined,
      messaged: form.messaged || false,
      talkedTo: form.talkedTo || false,
      briefedAboutClub: form.briefedAboutClub || false,
      briefedAboutSecurity: form.briefedAboutSecurity || false,
      fields: form.fields || [],
    }
    emit('save', data)
  } else {
    const update: MemberUpdate = {
      firstName: form.firstName,
      lastName: form.lastName,
      birthDate: form.birthDate || null,
      faculty: form.faculty || null,
      studentId: form.studentId || null,
      street: form.street || null,
      houseNumber: form.houseNumber || null,
      postalCode: form.postalCode || null,
      city: form.city || null,
      phoneLandline: form.phoneLandline || null,
      phoneMobile: form.phoneMobile || null,
      emailUniversity: form.emailUniversity || null,
      emailPrivate: form.emailPrivate || null,
      membershipType: form.membershipType,
      isHonoraryMember: form.isHonoraryMember,
      payment: form.payment,
      membershipStartDate: form.membershipStartDate,
      membershipEndDate: form.membershipEndDate || null,
      applicationSignaturePlace: form.applicationSignaturePlace || null,
      applicationSignatureDate: form.applicationSignatureDate || null,
      accountHolder: form.accountHolder || null,
      // Left empty means "keep what is stored" - the form never sees the
      // real IBAN, so it can't send it back
      ...(removeBankDetails.value ? { iban: null, bic: null } : {}),
      ...(!removeBankDetails.value && form.iban ? { iban: form.iban } : {}),
      ...(!removeBankDetails.value && form.bic ? { bic: form.bic } : {}),
      notes: form.notes || null,
    }
    emit('save', update)
  }

  visible.value = false
}
</script>
