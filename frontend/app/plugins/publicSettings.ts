// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { DEFAULT_PUBLIC_SETTINGS, type PublicSettings } from '~/composables/usePublicSettings'

// Runs after plugins/api.ts. On the server the values are fetched and
// travel to the browser with the page state, so the client does not ask again.
export default defineNuxtPlugin(async (nuxtApp) => {
  const { settings } = usePublicSettings()
  if (import.meta.server || settings.value.orgName === '') {
    try {
      settings.value = await nuxtApp.$api<PublicSettings>('/public/settings')
    } catch {
      settings.value = { ...DEFAULT_PUBLIC_SETTINGS }
    }
  }
})
