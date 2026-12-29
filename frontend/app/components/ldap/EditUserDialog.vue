<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <el-dialog
    v-model="visible"
    :title="t('ldapUsers.editDialog.title')"
    class="w-full max-w-md m-4"
    @closed="handleClose"
  >
    <div class="space-y-4">
      <div>
        <label for="ldap-edit-uid" class="block text-sm font-semibold mb-2">{{ t('ldapUsers.editDialog.fields.uid') }}</label>
        <el-input id="ldap-edit-uid" :model-value="user?.uid || ''" disabled class="w-full" />
      </div>

      <div>
        <label for="ldap-edit-first-name" class="block text-sm font-semibold mb-2">{{ t('ldapUsers.editDialog.fields.firstName') }} *</label>
        <el-input
          id="ldap-edit-first-name"
          v-model="form.givenName"
          :placeholder="t('ldapUsers.editDialog.fields.firstNamePlaceholder')"
          class="w-full"
          :class="{ 'is-error': errors.givenName }"
        />
        <small v-if="errors.givenName" class="text-[--el-color-danger]">{{ errors.givenName }}</small>
      </div>

      <div>
        <label for="ldap-edit-last-name" class="block text-sm font-semibold mb-2">{{ t('ldapUsers.editDialog.fields.lastName') }} *</label>
        <el-input
          id="ldap-edit-last-name"
          v-model="form.sn"
          :placeholder="t('ldapUsers.editDialog.fields.lastNamePlaceholder')"
          class="w-full"
          :class="{ 'is-error': errors.sn }"
        />
        <small v-if="errors.sn" class="text-[--el-color-danger]">{{ errors.sn }}</small>
      </div>

      <div>
        <label for="ldap-edit-mail" class="block text-sm font-semibold mb-2">{{ t('ldapUsers.editDialog.fields.email') }} *</label>
        <el-input
          id="ldap-edit-mail"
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
        <el-checkbox id="mailEnabled" v-model="form.mailEnabled" :disabled="!userStore.isBoard" />
        <label for="mailEnabled" class="text-sm font-semibold">{{ t('ldapUsers.editDialog.fields.mailEnabledLabel') }}</label>
      </div>

      <div>
        <label for="ldap-edit-phone" class="block text-sm font-semibold mb-2">{{ t('ldapUsers.editDialog.fields.phone') }}</label>
        <el-input
          id="ldap-edit-phone"
          v-model="form.mobile"
          :placeholder="t('ldapUsers.editDialog.fields.phonePlaceholder')"
          class="w-full"
        />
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
import { ref, reactive, computed } from 'vue'
import type { LdapUser } from '~/types/ldapUser'
import type { LdapUserUpdate } from '~/stores/useLdapUsersStore'
import type { Member } from '~/types/member'

const { t } = useI18n()
const { settings } = usePublicSettings()
const userStore = useUserStore()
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

const { $api } = useNuxtApp()

const visible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value),
})

const { form, linkedMemberPrivateEmail, linkedMemberUniversityEmail } = useLdapUserForm({
  user: () => props.user,
  visible: () => props.visible,
  mailDomain: () => settings.value.orgMailDomain,
  fetchMember: (uid) => $api<Pick<Member, 'emailPrivate' | 'emailUniversity'> | null>(`/members/by-ldap/${encodeURIComponent(uid)}`),
})

const errors = reactive<Partial<Record<keyof LdapUserUpdate, string>>>({})

const validateForm = (): boolean => {
  errors.givenName = ''
  errors.sn = ''
  errors.mail = ''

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
