<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
// Imprint and privacy policy are legally required as soon as the public
// application form is reachable (§ 5 DDG, Art. 13 GDPR). Both point at the
// club's existing pages and are configured per deployment; a link that isn't
// configured is left out rather than pointing nowhere.
const { imprintUrl, privacyUrl, appVersion } = useRuntimeConfig().public
const { t } = useI18n()

// The app is under the GPL - the source belongs one click away
const sourceUrl = useSourceUrl()
</script>

<template>
  <footer class="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 py-4 text-sm text-text-secondary">
    <a v-if="imprintUrl" class="underline text-text-secondary hover:text-text-color" :href="imprintUrl" target="_blank" rel="noopener">
      {{ t('common.legal.imprint') }}
    </a>
    <a v-if="privacyUrl" class="underline text-text-secondary hover:text-text-color" :href="privacyUrl" target="_blank" rel="noopener">
      {{ t('common.legal.privacy') }}
    </a>
    <NuxtLink class="underline text-text-secondary hover:text-text-color" to="/about">{{ t('common.legal.about') }}</NuxtLink>
    <a class="underline text-text-secondary hover:text-text-color" :href="sourceUrl" target="_blank" rel="noopener">{{ t('common.legal.source') }}</a>
    <span class="font-mono text-xs">{{ appVersion }}</span>
  </footer>
</template>
