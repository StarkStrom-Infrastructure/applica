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
