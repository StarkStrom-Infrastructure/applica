// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
export default defineNuxtRouteMiddleware(() => {
  const userStore = useUserStore()
  if (userStore.isLoggedIn) {
    return navigateTo(homePathFor(userStore.user), {
      replace: true,
    })
  }
})
