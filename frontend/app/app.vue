<script setup lang="ts">
import elEn from 'element-plus/dist/locale/en.mjs'
import elDe from 'element-plus/dist/locale/de.mjs'

const { locale } = useI18n()
const { settings } = usePublicSettings()
useHead({ title: () => settings.value.appName })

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
