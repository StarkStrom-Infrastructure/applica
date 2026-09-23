<template>
  <el-dialog
    v-model="visible"
    :title="t('ldapUsers.editDialog.title')"
    class="w-full max-w-md m-4"
    @closed="handleClose"
  >
    <div class="space-y-4">
      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('ldapUsers.editDialog.fields.uid') }}</label>
        <el-input :model-value="user?.uid || ''" disabled class="w-full" />
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('ldapUsers.editDialog.fields.firstName') }} *</label>
        <el-input
          v-model="form.givenName"
          :placeholder="t('ldapUsers.editDialog.fields.firstNamePlaceholder')"
          class="w-full"
          :class="{ 'is-error': errors.givenName }"
        />
        <small v-if="errors.givenName" class="text-[--el-color-danger]">{{ errors.givenName }}</small>
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('ldapUsers.editDialog.fields.lastName') }} *</label>
        <el-input
          v-model="form.sn"
          :placeholder="t('ldapUsers.editDialog.fields.lastNamePlaceholder')"
          class="w-full"
          :class="{ 'is-error': errors.sn }"
        />
        <small v-if="errors.sn" class="text-[--el-color-danger]">{{ errors.sn }}</small>
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('ldapUsers.editDialog.fields.email') }} *</label>
        <el-input
          v-model="form.mail"
          type="email"
          :placeholder="t('ldapUsers.editDialog.fields.emailPlaceholder')"
          class="w-full"
          :disabled="form.mailEnabled"
          :class="{ 'is-error': errors.mail }"
        />
        <small v-if="errors.mail" class="text-[--el-color-danger]">{{ errors.mail }}</small>
        <small v-if="form.mailEnabled" class="text-text-secondary">
          {{ t('ldapUsers.editDialog.fields.mailEnabledHint') }}
        </small>
        <small v-else class="text-text-secondary">
          {{ linkedMemberPrivateEmail ? t('ldapUsers.editDialog.fields.emailSourcePrivate') : linkedMemberUniversityEmail ? t('ldapUsers.editDialog.fields.emailSourceUniversity') : t('ldapUsers.editDialog.fields.emailSourceManual') }}
        </small>
      </div>

      <div class="flex items-center gap-3">
        <el-checkbox id="mailEnabled" v-model="form.mailEnabled" />
        <label for="mailEnabled" class="text-sm font-semibold">{{ t('ldapUsers.editDialog.fields.mailEnabledLabel') }}</label>
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('ldapUsers.editDialog.fields.phone') }}</label>
        <el-input
          v-model="form.mobile"
          :placeholder="t('ldapUsers.editDialog.fields.phonePlaceholder')"
          class="w-full"
        />
      </div>

      <div>
        <label class="block text-sm font-semibold mb-2">{{ t('ldapUsers.editDialog.fields.password') }}</label>
        <el-input
          v-model="form.userPassword"
          type="password"
          :placeholder="t('ldapUsers.editDialog.fields.passwordPlaceholder')"
          class="w-full"
          :class="{ 'is-error': errors.userPassword }"
        />
        <small v-if="errors.userPassword" class="text-[--el-color-danger]">{{ errors.userPassword }}</small>
        <small class="text-text-secondary">{{ t('ldapUsers.editDialog.fields.passwordHint') }}</small>
      </div>
    </div>

    <template #footer>
      <el-button plain :icon="IconTimes" @click="handleClose">
        {{ t('common.actions.cancel') }}
      </el-button>
      <el-button type="primary" :icon="IconCheck" :loading="loading" @click="handleSubmit">
        {{ t('common.actions.save') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, reactive, watch, computed } from 'vue'
import type { LdapUser, LdapUserUpdate } from '~/stores/useLdapUsersStore'

const { t } = useI18n()
const { isValidEmail } = useFormValidation()

type Props = {
  visible?: boolean
  user: LdapUser | null
}

type Emits = {
  (e: 'save', update: LdapUserUpdate): void
  (e: 'update:visible', value: boolean): void
}

const props = withDefaults(defineProps<Props>(), {
  visible: false,
})
const emit = defineEmits<Emits>()

const loading = ref(false)
const linkedMemberPrivateEmail = ref<string | null>(null)
const linkedMemberUniversityEmail = ref<string | null>(null)
const form = reactive<Partial<LdapUserUpdate>>({
  givenName: '',
  sn: '',
  mail: '',
  mobile: null,
  userPassword: '',
  mailEnabled: false,
})

const { $api } = useNuxtApp()

const visible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value),
})

// Get fallback email - prioritize private email, then university email
const getLinkedMemberEmail = (): string | null => {
  return linkedMemberPrivateEmail.value || linkedMemberUniversityEmail.value || null
}

// Initialize form when user changes
watch(
  () => props.user,
  (newUser) => {
    if (newUser) {
      form.givenName = newUser.givenName
      form.sn = newUser.sn
      form.mail = newUser.mail
      form.mobile = newUser.mobile || null
      form.userPassword = ''
      form.mailEnabled = !!newUser.mailEnabled
      linkedMemberPrivateEmail.value = null
      linkedMemberUniversityEmail.value = null
      fetchLinkedMemberEmail(newUser.uid)
    }
  },
  { immediate: true }
)

const starkMail = computed(() => {
  const first = (form.givenName || '').trim().toLowerCase()
  const last = (form.sn || '').trim().toLowerCase()
  if (!first || !last) return ''
  return `${first}.${last}@club.example`
})

const linkedMemberEmail = computed(() => getLinkedMemberEmail())

const fetchLinkedMemberEmail = async (uid: string): Promise<void> => {
  try {
    const member = await $api(`/members/by-ldap/${uid}`)
    linkedMemberPrivateEmail.value = member?.emailPrivate || null
    linkedMemberUniversityEmail.value = member?.emailUniversity || null

    if (!form.mailEnabled && linkedMemberEmail.value) {
      form.mail = linkedMemberEmail.value
    }
  } catch {
    linkedMemberPrivateEmail.value = null
    linkedMemberUniversityEmail.value = null
  }
}

watch(
  () => form.mailEnabled,
  (enabled) => {
    if (enabled) {
      if (starkMail.value) {
        form.mail = starkMail.value
      }
    } else {
      // Fallback: use private email, then university email
      const fallbackEmail = getLinkedMemberEmail()
      if (fallbackEmail) {
        form.mail = fallbackEmail
      }
    }
  }
)

watch(
  () => [form.givenName, form.sn] as const,
  () => {
    if (form.mailEnabled && starkMail.value) {
      form.mail = starkMail.value
    }
  }
)

const errors = reactive<Partial<Record<keyof LdapUserUpdate, string>>>({})

const validateForm = (): boolean => {
  errors.givenName = ''
  errors.sn = ''
  errors.mail = ''
  errors.userPassword = ''

  if (!form.givenName?.trim()) {
    errors.givenName = t('ldapUsers.editDialog.errors.firstNameRequired')
  }

  if (!form.sn?.trim()) {
    errors.sn = t('ldapUsers.editDialog.errors.lastNameRequired')
  }

  if (!form.mail?.trim()) {
    errors.mail = t('ldapUsers.editDialog.errors.emailRequired')
  } else if (!isValidEmail(form.mail)) {
    errors.mail = t('ldapUsers.editDialog.errors.emailInvalid')
  }

  if (form.userPassword && form.userPassword.length < 8) {
    errors.userPassword = t('ldapUsers.editDialog.errors.passwordTooShort')
  }

  return Object.values(errors).every((e) => !e)
}

const handleSubmit = async (): Promise<void> => {
  if (!validateForm()) {
    return
  }

  loading.value = true

  try {
    const update: LdapUserUpdate = {
      givenName: form.givenName!,
      sn: form.sn!,
      mail: form.mail!,
      mobile: form.mobile === '' ? null : form.mobile,
      mailEnabled: form.mailEnabled,
    }

    // Only include password if it's set
    if (form.userPassword) {
      update.userPassword = form.userPassword
    }

    emit('save', update)
    visible.value = false
  } finally {
    loading.value = false
  }
}

const handleClose = (): void => {
  visible.value = false
}
</script>
