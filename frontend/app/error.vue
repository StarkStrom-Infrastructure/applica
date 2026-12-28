<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
import type { NuxtError } from '#app'

const { t } = useI18n()

const props = defineProps<{
  error: NuxtError
}>()

function handleError(): void {
  clearError({ redirect: '/' })
}
</script>

<template>
  <div class="h-full flex items-center justify-center flex-col gap-4">
    <h1 class="text-4xl font-bold">
      {{ props.error.statusCode }}
    </h1>
    <p>{{ props.error.statusCode === 404 ? t('errors.notFound') : t('errors.generic') }}</p>
    <el-button @click="handleError">
      {{ t('errors.backHome') }}
    </el-button>
  </div>
</template>
