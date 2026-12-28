<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
// Layout of the pages reachable without a login (membership application):
// the brand bar without the portal navigation, and the legal footer.
const { t, locale, setLocale } = useI18n()
const { settings } = usePublicSettings()

function toggleLocale(): void {
  setLocale(locale.value === 'de' ? 'en' : 'de')
}
</script>

<template>
  <div class="flex flex-col min-h-full">
    <div class="flex items-center justify-between px-4 py-3 text-white app-header-gradient">
      <span class="flex items-center gap-2 font-bold text-lg tracking-tight">
        <img v-if="settings.logoUrl" :src="settings.logoUrl" :alt="settings.orgShortName" class="h-8 w-auto max-w-40 object-contain">
        <i v-else class="i-mdi-account-group-outline text-2xl text-brand" />
        {{ settings.appName }}
      </span>
      <button
        type="button"
        :aria-label="t('header.locale.toggle')"
        class="h-9 px-2 rounded-full flex items-center justify-center text-white/90 hover:bg-white/15 transition-colors cursor-pointer border-none bg-transparent text-sm font-semibold"
        @click="toggleLocale"
      >
        {{ locale.toUpperCase() }}
      </button>
    </div>

    <main class="flex-1">
      <slot />
    </main>

    <AppFooter />
  </div>
</template>

<style scoped>
/* Same bar as the portal header (see AppHeader.vue) */
.app-header-gradient {
  background: var(--app-header-bg);
  border-bottom: 3px solid var(--app-brand);
}
</style>
