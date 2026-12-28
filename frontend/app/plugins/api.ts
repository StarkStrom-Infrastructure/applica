// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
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
        request: String(request).split('?')[0],
        method: options.method || 'GET',
      })
    },
    async onResponseError({ request, options, response }) {
      const requestId = response.headers.get('x-request-id') || 'unknown'
      const responseData = (response as any)?._data

      // Request URLs can carry tokens in the query and error bodies can echo
      // personal data: production logs get the path and status only
      const dev = import.meta.dev
      const path = String(request).split('?')[0]
      logger.warn('API request failed', {
        request: dev ? request : path,
        method: options.method || 'GET',
        status: response.status,
        statusText: response.statusText,
        requestId,
        ...(dev ? { responseData } : {}),
      })

      if (response.status === 401 && route.path !== '/login') {
        // An expired or rejected token must not linger in the cookie or store
        userStore.logout()
        await nuxtApp.runWithContext(() => navigateTo('/login'))
      }

      // Don't show toast for validation errors (400) - let the component handle it
      // GET /me: "not linked" (404) and "ambiguous" (409) are shown by the
      // page / simply hide the header link, not as an error toast
      const quietMe = String(request).endsWith('/me') && [404, 409].includes(response.status)
      // LDAP user edit: 409 asks for a confirmation (mailbox account), see ldap-users.vue
      const quietMailbox =
        options.method === 'PUT' && response.status === 409 && /\/ldap\/users\/[^/]+$/.test(path ?? '')
      if (response.status !== 400 && !quietMe && !quietMailbox) {
        // A throw in this hook would replace the FetchError and hide the status from the caller
        nuxtApp.runWithContext(() => {
          const { $i18n } = useNuxtApp()
          useNotification().error($i18n.t('notify.api.genericError', { status: response.statusText || $i18n.t('notify.api.unknownError', { code: response.status }) }))
        })
      }
    },
  })

  return {
    provide: {
      api,
    },
  }
})
