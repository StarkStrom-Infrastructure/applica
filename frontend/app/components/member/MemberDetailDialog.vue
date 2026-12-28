<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<template>
  <el-dialog
    v-model="visible"
    :title="t('members.detailDialog.title')"
    class="w-full max-w-2xl m-4"
  >
    <div v-if="member" class="space-y-6">
      <!-- Personal Info -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.personalInfo') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="text-sm font-semibold text-text-color">{{ t('members.fields.membershipNumber') }}</label>
            <p class="text-text-color">{{ member.membershipNumber || '-' }}</p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.firstName') }}</label>
            <p class="text-text-color">{{ member.firstName }}</p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.lastName') }}</label>
            <p class="text-text-color">{{ member.lastName }}</p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.birthDate') }}</label>
            <p class="text-text-color">{{ member.birthDate ? formatDate(member.birthDate) : '-' }}</p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.faculty') }}</label>
            <p class="text-text-color">{{ member.faculty || '-' }}</p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.studentId') }}</label>
            <p class="text-text-color">{{ member.studentId || '-' }}</p>
          </div>
        </div>
      </div>

      <!-- Address -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.address') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div class="col-span-2">
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.street') }}</label>
            <p class="text-text-color">{{ member.street || '-' }}</p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.houseNumber') }}</label>
            <p class="text-text-color">{{ member.houseNumber || '-' }}</p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.postalCode') }}</label>
            <p class="text-text-color">{{ member.postalCode || '-' }}</p>
          </div>
          <div class="col-span-2">
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.city') }}</label>
            <p class="text-text-color">{{ member.city || '-' }}</p>
          </div>
          <div class="col-span-2">
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.country') }}</label>
            <p class="text-text-color">{{ member.country || '-' }}</p>
          </div>
        </div>
      </div>

      <!-- Contact -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.contact') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.phoneLandline') }}</label>
            <p class="text-text-color">{{ member.phoneLandline || '-' }}</p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.phoneMobile') }}</label>
            <p class="text-text-color">{{ member.phoneMobile || '-' }}</p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.emailUniversity') }}</label>
            <p class="text-text-color break-all">{{ member.emailUniversity || '-' }}</p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.emailPrivate') }}</label>
            <p class="text-text-color break-all">{{ member.emailPrivate || '-' }}</p>
          </div>
        </div>
      </div>

      <!-- Membership -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.membership') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.membershipType') }}</label>
            <el-tag :type="getMembershipTypeSeverity(member.membershipType)">
              {{ getMembershipTypeLabel(member.membershipType, t) }}
            </el-tag>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.isHonoraryMember') }}</label>
            <p class="text-text-color">{{ member.isHonoraryMember ? t('common.yes') : t('common.no') }}</p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.publicationConsent') }}</label>
            <p class="text-text-color">
              {{ member.publicationReconfirm ? t('members.fields.publicationConsentReconfirm', { date: formatDate(member.publicationConsentAt ?? null) }) : member.publicationConsentAt ? t('members.fields.publicationConsentGiven', { date: formatDate(member.publicationConsentAt) }) : member.publicationConsentWithdrawnAt ? t('members.fields.publicationConsentWithdrawnOn', { date: formatDate(member.publicationConsentWithdrawnAt) }) : t('members.fields.publicationConsentNone') }}
            </p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.membershipStartDate') }}</label>
            <p class="text-text-color">{{ formatDate(member.membershipStartDate) }}</p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.membershipEndDate') }}</label>
            <p class="text-text-color">{{ member.membershipEndDate ? formatDate(member.membershipEndDate) : '-' }}</p>
          </div>
        </div>
      </div>

      <InstructionPaperEntries v-if="userStore.isBoard" :member-id="member.id" />

      <!-- Application Data -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.application') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.applicationSignaturePlace') }}</label>
            <p class="text-text-color">{{ member.applicationSignaturePlace || '-' }}</p>
          </div>
          <div>
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.applicationSignatureDate') }}</label>
            <p class="text-text-color">{{ member.applicationSignatureDate ? formatDate(member.applicationSignatureDate) : '-' }}</p>
          </div>
        </div>
      </div>

      <!-- Banking -->
      <div>
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.form.sections.banking') }}</h3>
        <div class="grid grid-cols-2 gap-4">
          <div class="col-span-2">
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.paymentMethod') }}</label>
            <p class="text-text-color">{{ t(`members.form.paymentMethod.options.${member.paymentMethod ?? 'direct_debit'}`) }}</p>
          </div>
          <div v-if="member.paymentMethod !== 'transfer' && member.sepaMandateSignedOn" class="col-span-2">
            <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.sepaMandateSignedOn') }}</label>
            <p class="text-text-color">{{ formatDate(member.sepaMandateSignedOn) }}</p>
            <small v-if="member.sepaMandateDateSource" class="text-text-muted">{{ t(`members.form.sepaMandate.source.${member.sepaMandateDateSource}`) }}</small>
          </div>
          <template v-if="member.accountHolder || member.ibanMasked || member.bic">
            <div class="col-span-2">
              <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.accountHolder') }}</label>
              <p class="text-text-color">{{ member.accountHolder || '-' }}</p>
            </div>
            <div class="col-span-2">
              <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.iban') }}</label>
              <p class="text-text-color font-mono">{{ member.ibanMasked || '-' }}</p>
            </div>
            <div class="col-span-2">
              <label class="text-sm font-semibold text-text-secondary">{{ t('members.fields.bic') }}</label>
              <p class="text-text-color font-mono">{{ member.bic || '-' }}</p>
            </div>
          </template>
        </div>
      </div>

      <!-- Notes -->
      <div v-if="member.notes">
        <h3 class="font-semibold text-lg mb-3 border-b border-surface-border pb-2 text-text-color">{{ t('members.fields.notes') }}</h3>
        <p class="text-text-color whitespace-pre-wrap">{{ member.notes }}</p>
      </div>

      <!-- Metadata -->
      <div class="text-xs text-text-muted pt-2 border-t border-surface-border">
        <p>{{ t('members.detailDialog.createdAt', { date: formatDateTime(member.createdAt) }) }}</p>
        <p>{{ t('members.detailDialog.updatedAt', { date: formatDateTime(member.updatedAt) }) }}</p>
      </div>
    </div>

    <template #footer>
      <el-button plain :icon="IconTimes" @click="visible = false">
        {{ t('common.actions.close') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { Member } from '~/types/member'

const { t, locale } = useI18n()
const userStore = useUserStore()

type Props = {
  visible?: boolean
  member: Member | null
}

type Emits = {
  (e: 'update:visible', value: boolean): void
}

const props = withDefaults(defineProps<Props>(), {
  visible: false,
})
const emit = defineEmits<Emits>()

const visible = computed({
  get: () => props.visible,
  set: (value) => emit('update:visible', value),
})


function formatDate(date: string | null): string {
  if (!date) return '-'
  return new Date(date).toLocaleDateString(locale.value)
}

function formatDateTime(date: string): string {
  return new Date(date).toLocaleString(locale.value)
}
</script>
