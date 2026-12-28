<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
  SPDX-License-Identifier: GPL-3.0-only
-->
<script setup lang="ts">
// Explicit import needed here: Nuxt's utils/ auto-import resolves these as
// plain JS bindings (fine for the `:icon="IconXxx"` prop pattern used
// elsewhere), but using them as template tags (<IconMoon />) requires the
// SFC compiler to see them as local imports to resolve them as components.
import { IconMoon, IconSunny } from '~/utils/icons'

const userStore = useUserStore()
const route = useRoute()
const colorMode = useColorMode()
const { t, locale, setLocale } = useI18n()
const { settings } = usePublicSettings()

const initials = computed(
  () =>
    userStore.user?.name
      .split(' ')
      .map((word) => word[0]?.toUpperCase())
      .join('') ?? ''
)

const isDark = computed(() => colorMode.value === 'dark')

const applicationsStore = useMembershipApplicationsStore()
const dunningStore = useDunningStore()
const groupsStore = useGroupsStore()

const myDataStore = useMyDataStore()
const instructionsStore = useInstructionsStore()

// Members see no portal navigation, only their own data
const navItems = computed(() =>
  userStore.isMember
    ? []
    : [
        { path: '/members', label: t('header.nav.members') },
        { path: '/membership-applications', label: t('header.nav.applications'), badge: applicationsStore.pendingCount },
        { path: '/ldap-users', label: t('header.nav.ldap') },
        ...(groupsStore.allowed ? [{ path: '/groups', label: t('header.nav.groups') }] : []),
        ...(dunningStore.allowed ? [{ path: '/dunning', label: t('header.nav.dunning') }] : []),
        ...(userStore.isBoard ? [{ path: '/sepa', label: t('header.nav.sepa') }] : []),
        ...(userStore.isBoard && settings.value.slackEnabled ? [{ path: '/slack', label: t('header.nav.slack') }] : []),
        ...(userStore.isBoard ? [{ path: '/audit-log', label: t('header.nav.auditLog') }] : []),
        ...(userStore.isBoard || instructionsStore.access.instructor || instructionsStore.access.viewer ? [{ path: '/instructions', label: t('header.nav.instructions') }] : []),
        // Portal users who are members too: only with a linked record
        ...(myDataStore.data ? [{ path: MY_DATA_PATH, label: t('header.nav.myData') }] : []),
      ]
)

// The badge shows how many applications are waiting; refreshed when the
// header mounts, i.e. on every full page load
onMounted(() => {
  if (userStore.isLoggedIn && !userStore.isMember) {
    applicationsStore.fetchPendingCount()
    dunningStore.fetchAccess()
    groupsStore.fetchGroups()
    instructionsStore.fetchAccess()
    // Only when the backend has self-service switched on
    useNuxtApp()
      .$api<{ memberSelfService?: boolean }>('/auth/methods')
      .then((methods) => (methods.memberSelfService ? myDataStore.fetch(true) : undefined))
      .catch(() => undefined)
  }
})

function toggleColorMode(): void {
  colorMode.preference = isDark.value ? 'light' : 'dark'
}

function toggleLocale(): void {
  setLocale(locale.value === 'de' ? 'en' : 'de')
}

function onMenuCommand(command: 'about' | 'logout'): void {
  if (command === 'logout') {
    userStore.logout()
    navigateTo('/login')
  } else {
    navigateTo('/about')
  }
}
</script>
<template>
  <div class="flex items-center justify-between px-4 py-3 text-white app-header-gradient">
    <div class="flex items-center gap-6">
      <span class="flex items-center gap-2 font-bold text-lg tracking-tight">
        <img v-if="settings.logoUrl" :src="settings.logoUrl" :alt="settings.orgShortName" class="h-8 w-auto max-w-40 object-contain">
        <i v-else class="i-mdi-account-group-outline text-2xl text-brand" />
        {{ settings.appName }}
      </span>
      <div class="hidden md:flex gap-2">
        <button
          v-for="item in navItems"
          :key="item.path"
          type="button"
          class="px-3 py-1.5 rounded-md text-sm font-medium transition-colors cursor-pointer border-none"
          :aria-current="route.path === item.path ? 'page' : undefined"
          :class="route.path === item.path
            ? 'bg-brand text-brand-text'
            : 'bg-transparent text-white/85 hover:bg-white/15 hover:text-white'"
          @click="navigateTo(item.path)"
        >
          {{ item.label }}
          <span
            v-if="item.badge"
            class="ml-1 px-1.5 rounded-full bg-brand text-brand-text text-xs font-bold"
          >{{ item.badge }}</span>
        </button>
      </div>
    </div>
    <div class="flex items-center gap-1">
      <el-tooltip :content="t('header.locale.toggle')">
        <button
          type="button"
          :aria-label="t('header.locale.toggle')"
          class="h-9 px-2 rounded-full flex items-center justify-center text-white/90 hover:bg-white/15 transition-colors cursor-pointer border-none bg-transparent text-sm font-semibold"
          @click="toggleLocale"
        >
          {{ locale.toUpperCase() }}
        </button>
      </el-tooltip>
      <el-tooltip :content="isDark ? t('header.colorMode.toLight') : t('header.colorMode.toDark')">
        <button
          type="button"
          :aria-label="t('header.colorMode.toggle')"
          class="w-9 h-9 rounded-full flex items-center justify-center text-white/90 hover:bg-white/15 transition-colors cursor-pointer border-none bg-transparent"
          @click="toggleColorMode"
        >
          <!-- ClientOnly: colorMode.value is deliberately left unresolved
               (unknown: true) during SSR - the real preference (cookie or
               system) is only known once the client plugin runs, so reading
               isDark for SSR output would always mismatch on hydration. -->
          <ClientOnly>
            <IconSunny v-if="isDark" class="w-5 h-5" />
            <IconMoon v-else class="w-5 h-5" />
            <template #fallback>
              <span class="w-5 h-5 block" />
            </template>
          </ClientOnly>
        </button>
      </el-tooltip>
      <el-dropdown trigger="click" class="ml-2" @command="(command: string) => command.startsWith('/') ? navigateTo(command) : onMenuCommand(command as 'about' | 'logout')">
        <el-avatar :aria-label="t('header.menu.open')" class="cursor-pointer !bg-brand !text-brand-text font-semibold" :size="36">
          {{ initials }}
        </el-avatar>
        <template #dropdown>
          <el-dropdown-menu>
            <!-- The navigation bar is hidden on narrow screens and at high zoom -->
            <el-dropdown-item v-for="item in navItems" :key="item.path" :command="item.path" class="md:!hidden">
              {{ item.label }}
            </el-dropdown-item>
            <el-dropdown-item command="about" :divided="navItems.length > 0" :icon="IconInfoCircle">
              {{ t('header.menu.about') }}
            </el-dropdown-item>
            <el-dropdown-item command="logout" :icon="IconSignOut">
              {{ t('header.menu.logout') }}
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>
  </div>
</template>

<style scoped>
/* Dark bar with a brand-orange accent: white text on the orange itself
   would only reach 2.9:1 (WCAG AA needs 4.5:1) */
.app-header-gradient {
  background: var(--app-header-bg);
  border-bottom: 3px solid var(--app-brand);
}
</style>
