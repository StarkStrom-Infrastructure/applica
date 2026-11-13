export default defineNuxtPlugin((nuxtApp) => {
  const config = useRuntimeConfig()
  const userStore = useUserStore()
  const route = useRoute()
  const logger = useLogger('ApiPlugin')

  const api = $fetch.create({
    baseURL: (import.meta.server && config.apiBaseURL) || config.public.apiBaseURL,
    onRequest({ request, options }) {
      if (userStore.token) {
        options.headers.set('Authorization', `Bearer ${userStore.token}`)
      }

      // Lets the backend pick the right language for locale-sensitive
      // generated documents (welcome email, termination PDF) - backend
      // request validation/error messages themselves stay English for now.
      const { $i18n } = useNuxtApp()
      options.headers.set('X-Locale', $i18n.locale.value)

      logger.debug('API request started', {
        request,
        method: options.method || 'GET',
      })
    },
    async onResponseError({ request, options, response }) {
      const requestId = response.headers.get('x-request-id') || 'unknown'
      const responseData = (response as any)?._data

      logger.warn('API request failed', {
        request,
        method: options.method || 'GET',
        status: response.status,
        statusText: response.statusText,
        requestId,
        responseData,
      })

      if (response.status === 401 && route.path !== '/login') {
        await nuxtApp.runWithContext(() => navigateTo('/login'))
      }

      // Don't show toast for validation errors (400) - let the component handle it
      // GET /me: "not linked" (404) and "ambiguous" (409) are shown by the
      // page / simply hide the header link, not as an error toast
      const quietMe = String(request).endsWith('/me') && [404, 409].includes(response.status)
      if (response.status !== 400 && !quietMe) {
        const { $i18n } = useNuxtApp()
        useNotification().error($i18n.t('notify.api.genericError', { status: response.statusText || 'Unknown error' }))
      }
    },
  })

  return {
    provide: {
      api,
    },
  }
})
