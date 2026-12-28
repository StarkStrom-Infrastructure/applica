<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
/**
 * Result of confirming an application, ?status=ok|already|invalid. Reached
 * from the button on /mitgliedsantrag/bestaetigen, or from there directly
 * when the link was used before - by the applicant or by a mail scanner.
 */
// Used as template tags inside <el-icon>, which needs a local import
import { IconCheckCircle, IconExclamationTriangle } from '~/utils/icons'

definePageMeta({ layout: 'public' })

const { t } = useI18n()
const route = useRoute()
const status = computed(() => (route.query.status === 'ok' || route.query.status === 'already' ? route.query.status : 'invalid'))
const ok = computed(() => status.value !== 'invalid')
</script>

<template>
  <div class="mx-auto max-w-xl p-4">
    <el-card>
      <div class="space-y-3 text-center py-6">
        <el-icon :size="48" :class="ok ? 'text-[--el-color-success]' : 'text-[--el-color-danger]'">
          <IconCheckCircle v-if="ok" />
          <IconExclamationTriangle v-else />
        </el-icon>
        <h1 class="text-2xl font-bold">
          {{ t(`application.confirmed.${status}Title`) }}
        </h1>
        <p>{{ t(`application.confirmed.${status}Text`) }}</p>
        <el-button v-if="!ok" type="primary" @click="navigateTo('/mitgliedsantrag')">
          {{ t('application.confirmed.backToForm') }}
        </el-button>
      </div>
    </el-card>
  </div>
</template>
