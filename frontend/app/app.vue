<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
  SPDX-License-Identifier: GPL-3.0-only
-->
<script setup lang="ts">
import elEn from 'element-plus/dist/locale/en.mjs'
import elDe from 'element-plus/dist/locale/de.mjs'

const { locale, t } = useI18n()
const { settings } = usePublicSettings()
const route = useRoute()
// Every page of the portal has its own document title (WCAG 2.4.2)
const PAGE_TITLES: Record<string, string> = {
  '/members': 'header.nav.members',
  '/ldap-users': 'header.nav.ldap',
  '/membership-applications': 'header.nav.applications',
  '/dunning': 'header.nav.dunning',
  '/sepa': 'header.nav.sepa',
  '/slack': 'header.nav.slack',
  '/instructions': 'header.nav.instructions',
  '/audit-log': 'header.nav.auditLog',
  '/my-data': 'header.nav.myData',
}
const pageTitle = (): string => {
  const key = PAGE_TITLES[route.path]
  return key ? `${t(key)} - ${settings.value.appName}` : settings.value.appName
}
// The club's own logo in the browser tab if there is one, else Applica's icon
useHead({
  title: pageTitle,
  htmlAttrs: { lang: locale },
  link: () => settings.value.logoUrl
    ? [{ key: 'icon', rel: 'icon', href: settings.value.logoUrl }]
    : [
        { key: 'icon', rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
        { key: 'touch-icon', rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
      ],
})

// Element Plus's own built-in strings (table empty-state, pagination,
// date-picker month/weekday names) aren't covered by our $t() messages -
// they need this separate config-provider wiring to follow the app locale.
const elLocale = computed(() => (locale.value === 'de' ? elDe : elEn))
</script>

<template>
  <el-config-provider :locale="elLocale">
    <div class="h-full">
      <NuxtRouteAnnouncer />
      <NuxtLoadingIndicator />
      <NuxtLayout>
        <NuxtPage />
      </NuxtLayout>
    </div>
  </el-config-provider>
</template>
