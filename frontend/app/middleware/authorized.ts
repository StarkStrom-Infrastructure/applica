// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
export default defineNuxtRouteMiddleware(() => {
  const userStore = useUserStore()
  if (!userStore.isLoggedIn) {
    return navigateTo('/login', {
      replace: true,
    })
  }

  // Portal pages: a member's token is refused by the backend anyway
  if (userStore.isMember) {
    return navigateTo(MY_DATA_PATH, { replace: true })
  }
})
