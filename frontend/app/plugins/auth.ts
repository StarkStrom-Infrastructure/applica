// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
export default defineNuxtPlugin(async () => {
  const userStore = useUserStore()

  if (!userStore.isLoggedIn) {
    try {
      await userStore.verify()
    } catch (err) {
      // Only a refused token ends the session: a restarting or rate-limiting
      // backend must not delete the cookie
      const status = (err as { statusCode?: number })?.statusCode
      if (status === 401 || status === 403) userStore.logout()
    }
  }
})
