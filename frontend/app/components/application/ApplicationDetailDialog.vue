<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
/**
 * All data of one membership application, as submitted: the bank details in
 * the clear (they are encrypted at rest), the four declarations with their
 * timestamps, and the drawn signature.
 */
import { computed } from 'vue'
import type { MembershipApplicationDetail } from '~/types/membershipApplication'

type Props = {
  application: MembershipApplicationDetail | null
  visible?: boolean
}

const { application, visible = false } = defineProps<Props>()
const emit = defineEmits<{ (e: 'update:visible', value: boolean): void }>()

const { t, locale } = useI18n()

const isVisible = computed({
  get: () => visible,
  set: (value) => emit('update:visible', value),
})

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString(locale.value) : '-'
}

function formatDateTime(value: string | null): string {
  return value ? new Date(value).toLocaleString(locale.value) : t('application.portal.detail.notGiven')
}

const address = computed(() =>
  application
    ? [
        [application.street, application.houseNumber].filter(Boolean).join(' '),
        [application.postalCode, application.city].filter(Boolean).join(' '),
      ]
        .filter(Boolean)
        .join(', ')
    : '-'
)

const consents = computed(() => [
  { key: 'statutes', at: application?.consentStatutesAt ?? null },
  { key: 'sepa', at: application?.consentSepaAt ?? null },
  { key: 'nda', at: application?.consentNdaAt ?? null },
  { key: 'privacy', at: application?.consentPrivacyAt ?? null },
  { key: 'publication', at: application?.consentPublicationAt ?? null },
])
</script>

<template>
  <el-dialog v-model="isVisible" :title="t('application.portal.detail.title')" class="w-full max-w-3xl m-4">
    <div v-if="application" class="space-y-4">
      <el-alert
        v-if="application.status === 'unconfirmed'"
        type="warning"
        :title="t('application.portal.detail.unconfirmedHint')"
        :closable="false"
        show-icon
      />
      <el-alert
        v-else-if="application.status === 'accepted' && application.memberId"
        type="success"
        :title="t('application.portal.detail.memberCreated', { id: application.memberId })"
        :closable="false"
        show-icon
      />
      <el-alert
        v-else-if="application.status === 'rejected'"
        type="error"
        :title="t('application.portal.detail.rejectedWith', { reason: application.rejectionReason || '-' })"
        :closable="false"
        show-icon
      />

      <el-descriptions :title="t('application.portal.detail.sections.person')" :column="2" border>
        <el-descriptions-item :label="t('application.fields.firstName')">{{ application.firstName }}</el-descriptions-item>
        <el-descriptions-item :label="t('application.fields.lastName')">{{ application.lastName }}</el-descriptions-item>
        <el-descriptions-item :label="t('application.fields.birthDate')">{{ formatDate(application.birthDate) }}</el-descriptions-item>
        <el-descriptions-item :label="t('application.fields.studentId')">{{ application.studentId || '-' }}</el-descriptions-item>
        <el-descriptions-item :label="t('application.fields.faculty')">{{ application.faculty || '-' }}</el-descriptions-item>
      </el-descriptions>

      <el-descriptions :title="t('application.portal.detail.sections.contact')" :column="2" border>
        <el-descriptions-item :label="t('application.portal.detail.labels.address')" :span="2">{{ address }}</el-descriptions-item>
        <el-descriptions-item :label="t('application.fields.emailPrivate')">{{ application.emailPrivate }}</el-descriptions-item>
        <el-descriptions-item :label="t('application.portal.detail.labels.emailUniversity')">{{ application.emailUniversity || '-' }}</el-descriptions-item>
        <el-descriptions-item :label="t('application.fields.phoneMobile')">{{ application.phoneMobile || '-' }}</el-descriptions-item>
        <el-descriptions-item :label="t('application.portal.detail.labels.phoneLandline')">{{ application.phoneLandline || '-' }}</el-descriptions-item>
      </el-descriptions>

      <el-descriptions :title="t('application.portal.detail.sections.emergency')" :column="2" border>
        <el-descriptions-item :label="t('application.portal.detail.labels.emergencyContactName')">{{ application.emergencyContactName || '-' }}</el-descriptions-item>
        <el-descriptions-item :label="t('application.portal.detail.labels.emergencyContactPhone')">{{ application.emergencyContactPhone || '-' }}</el-descriptions-item>
      </el-descriptions>

      <el-descriptions :title="t('application.portal.detail.sections.sepa')" :column="2" border>
        <el-descriptions-item :label="t('application.fields.accountHolder')">{{ application.accountHolder || '-' }}</el-descriptions-item>
        <el-descriptions-item :label="t('application.fields.iban')">
          <span class="font-mono">{{ application.iban || application.ibanMasked || '-' }}</span>
        </el-descriptions-item>
        <el-descriptions-item :label="t('application.fields.bic')">{{ application.bic || '-' }}</el-descriptions-item>
      </el-descriptions>

      <el-descriptions :title="t('application.portal.detail.sections.consents')" :column="1" border>
        <el-descriptions-item
          v-for="consent in consents"
          :key="consent.key"
          :label="t(`application.consents.${consent.key}`)"
        >
          {{ formatDateTime(consent.at) }}
        </el-descriptions-item>
      </el-descriptions>

      <div>
        <p class="text-sm font-semibold mb-2">
          {{ t('application.portal.detail.signature') }} ({{ application.signedPlace || '-' }}, {{ formatDate(application.signedAt) }})
        </p>
        <img
          v-if="application.signaturePng"
          :src="application.signaturePng"
          :alt="t('application.portal.detail.signature')"
          class="max-h-32 rounded border border-solid border-surface-border bg-white p-2"
        >
        <span v-else class="text-text-secondary">-</span>
      </div>

      <p v-if="application.reviewedBy" class="text-sm text-text-secondary">
        {{ t('application.portal.detail.reviewedBy', { name: application.reviewedBy, date: formatDateTime(application.reviewedAt) }) }}
      </p>
    </div>

    <template #footer>
      <el-button plain @click="isVisible = false">{{ t('common.actions.close') }}</el-button>
    </template>
  </el-dialog>
</template>
