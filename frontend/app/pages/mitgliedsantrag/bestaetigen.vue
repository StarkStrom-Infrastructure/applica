<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
/**
 * Target of the confirmation link in the application mail. Opening it
 * changes nothing: mail scanners open every link in a mail, some before the
 * applicant does. Only the button confirms; the result is shown on
 * /mitgliedsantrag/bestaetigt.
 */
// Used as a template tag inside <el-icon>, which needs a local import
import { IconCheckCircle } from '~/utils/icons'

definePageMeta({ layout: 'public' })

type LinkState = 'unconfirmed' | 'confirmed' | 'invalid'
type ConfirmResult = 'confirmed' | 'already-confirmed'

const { t } = useI18n()
const { $api } = useNuxtApp()
const route = useRoute()

const token = computed(() => (typeof route.query.token === 'string' ? route.query.token : ''))
const checking = ref(true)
const confirming = ref(false)

function showResult(status: 'ok' | 'already' | 'invalid'): ReturnType<typeof navigateTo> {
  return navigateTo({ path: '/mitgliedsantrag/bestaetigt', query: { status } }, { replace: true })
}

// In the browser only: during server-side rendering the lookup would come
// from the frontend server's address and count against its rate limit
onMounted(async () => {
  if (!token.value) {
    await showResult('invalid')
    return
  }

  try {
    const { state } = await $api<{ state: LinkState }>('/membership-applications/confirm/status', {
      query: { token: token.value },
    })
    if (state === 'confirmed') {
      await showResult('already')
      return
    }
    if (state === 'invalid') {
      await showResult('invalid')
      return
    }
  } catch {
    // The button still works, and its answer is the one that counts
  }
  checking.value = false
})

async function confirm(): Promise<void> {
  if (confirming.value) return

  confirming.value = true
  try {
    const { state } = await $api<{ state: ConfirmResult }>('/membership-applications/confirm', {
      method: 'POST',
      body: { token: token.value },
    })
    await showResult(state === 'confirmed' ? 'ok' : 'already')
  } catch (err: unknown) {
    // 400 = unknown or expired token; anything else is reported by the API
    // plugin, and the button stays for another try
    if ((err as { statusCode?: number })?.statusCode === 400) {
      await showResult('invalid')
    }
  } finally {
    confirming.value = false
  }
}
</script>

<template>
  <div class="mx-auto max-w-xl p-4">
    <el-card>
      <div class="space-y-3 text-center py-6">
        <el-icon :size="48" class="text-[--el-color-primary]">
          <IconCheckCircle />
        </el-icon>
        <h1 class="text-2xl font-bold">
          {{ t('application.confirm.title') }}
        </h1>
        <p>{{ t('application.confirm.text') }}</p>
        <el-button type="primary" size="large" :loading="checking || confirming" @click="confirm">
          {{ t('application.confirm.button') }}
        </el-button>
      </div>
    </el-card>
  </div>
</template>
