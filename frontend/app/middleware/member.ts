/** For the member's own page: any logged-in user (portal users included) */
export default defineNuxtRouteMiddleware(() => {
  const userStore = useUserStore()
  if (!userStore.isLoggedIn) {
    return navigateTo('/login', { replace: true })
  }
})
