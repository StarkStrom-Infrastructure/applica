<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
/**
 * Footer of the login card: the links a visitor may need before signing in -
 * imprint and privacy policy (legally required), and the source code, since
 * the app is under the GPL.
 */
const { imprintUrl, privacyUrl } = useRuntimeConfig().public
const { t } = useI18n()

const sourceUrl = useSourceUrl()
</script>

<template>
  <div class="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 mt-6 text-xs text-text-secondary">
    <a class="underline text-text-secondary hover:text-text-color" :href="sourceUrl" target="_blank" rel="noopener">{{ t('common.legal.source') }}</a>
    <a v-if="imprintUrl" class="underline text-text-secondary hover:text-text-color" :href="imprintUrl" target="_blank" rel="noopener">
      {{ t('common.legal.imprint') }}
    </a>
    <a v-if="privacyUrl" class="underline text-text-secondary hover:text-text-color" :href="privacyUrl" target="_blank" rel="noopener">
      {{ t('common.legal.privacy') }}
    </a>
  </div>
</template>
