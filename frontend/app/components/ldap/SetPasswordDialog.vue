<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <el-dialog v-model="visible" :title="t('ldapUsers.passwordDialog.title')" class="w-full max-w-md m-4" @closed="reset">
    <div class="space-y-4">
      <div>
        <label for="set-password-uid" class="block text-sm font-semibold mb-2">{{ t('ldapUsers.passwordDialog.uid') }}</label>
        <el-input id="set-password-uid" :model-value="user?.uid || ''" disabled class="w-full" />
      </div>

      <div>
        <label for="set-password-new" class="block text-sm font-semibold mb-2">{{ t('ldapUsers.passwordDialog.password') }} *</label>
        <el-input
          id="set-password-new"
          v-model="password"
          :type="generated ? 'text' : 'password'"
          autocomplete="new-password"
          :placeholder="t('ldapUsers.passwordDialog.placeholder')"
          class="w-full"
          :class="{ 'is-error': error }"
          @input="generated = false"
        />
        <small v-if="error" class="text-[--el-color-danger]">{{ error }}</small>
        <div class="flex gap-2 mt-2">
          <el-button plain :icon="IconKey" @click="generate">{{ t('ldapUsers.passwordDialog.generate') }}</el-button>
          <el-button v-if="generated" plain :icon="IconCopy" @click="copy">{{ t('ldapUsers.passwordDialog.copy') }}</el-button>
        </div>
        <small v-if="generated" class="block mt-2 text-text-secondary">{{ t('ldapUsers.passwordDialog.shownOnce') }}</small>
      </div>

      <el-checkbox v-model="confirmed">{{ t('ldapUsers.passwordDialog.confirm') }}</el-checkbox>
    </div>

    <template #footer>
      <el-button plain :icon="IconTimes" @click="visible = false">{{ t('common.actions.cancel') }}</el-button>
      <el-button type="primary" :icon="IconCheck" :loading="loading" :disabled="!confirmed || !password" @click="submit">
        {{ t('ldapUsers.passwordDialog.submit') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import type { LdapUser } from '~/types/ldapUser'
import { generatePassword } from '~/utils/generatePassword'

const { t } = useI18n()
const notify = useNotification()

const props = withDefaults(defineProps<{ visible?: boolean; user: LdapUser | null; loading?: boolean }>(), {
  visible: false,
  loading: false,
})
const emit = defineEmits<{
  (e: 'save', password: string): void
  (e: 'update:visible', value: boolean): void
}>()

const visible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value),
})

const password = ref('')
const generated = ref(false)
const confirmed = ref(false)
const error = ref('')

// The password must not outlive the dialog
const reset = (): void => {
  password.value = ''
  generated.value = false
  confirmed.value = false
  error.value = ''
}

const generate = (): void => {
  password.value = generatePassword()
  generated.value = true
  error.value = ''
}

const copy = async (): Promise<void> => {
  try {
    await navigator.clipboard.writeText(password.value)
    notify.success(t('ldapUsers.passwordDialog.copied'))
  } catch {
    notify.error(t('members.page.notify.copyFailed'))
  }
}

const submit = (): void => {
  const value = password.value
  // Same rules as the backend schema (it stays authoritative)
  error.value =
    value.length < 12
      ? t('ldapUsers.passwordDialog.errors.tooShort')
      : value.length > 128
        ? t('ldapUsers.passwordDialog.errors.tooLong')
        : // eslint-disable-next-line no-control-regex
          /[\u0000-\u001f\u007f-\u009f]/.test(value)
          ? t('ldapUsers.passwordDialog.errors.control')
          : ''
  if (!error.value) emit('save', value)
}
</script>
