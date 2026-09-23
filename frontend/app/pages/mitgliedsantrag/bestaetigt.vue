<script setup lang="ts">
/**
 * Landing page of the confirmation link in the application mail. The API
 * confirms the application and redirects here with ?status=ok|invalid.
 */
// Used as template tags inside <el-icon>, which needs a local import
import { IconCheckCircle, IconExclamationTriangle } from '~/utils/icons'

definePageMeta({ layout: 'public' })

const { t } = useI18n()
const route = useRoute()
const ok = computed(() => route.query.status === 'ok')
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
          {{ ok ? t('application.confirmed.okTitle') : t('application.confirmed.invalidTitle') }}
        </h1>
        <p>{{ ok ? t('application.confirmed.okText') : t('application.confirmed.invalidText') }}</p>
        <el-button v-if="!ok" type="primary" @click="navigateTo('/mitgliedsantrag')">
          {{ t('application.confirmed.backToForm') }}
        </el-button>
      </div>
    </el-card>
  </div>
</template>
