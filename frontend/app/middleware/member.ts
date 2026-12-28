// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/** For the member's own page: any logged-in user (portal users included) */
export default defineNuxtRouteMiddleware(() => {
  const userStore = useUserStore()
  if (!userStore.isLoggedIn) {
    return navigateTo('/login', { replace: true })
  }
})
