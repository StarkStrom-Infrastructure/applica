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
