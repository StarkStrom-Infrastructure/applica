// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
export default defineNuxtConfig({
  app: {
    head: {
      title: 'Applica',
    },
  },
  runtimeConfig: {
    // Server-side only (NUXT_API_BASE_URL): the API address to use during SSR
    // when the public one isn't reachable from the frontend server, e.g.
    // http://backend:8080/api inside Docker. Falls back to the public URL.
    apiBaseURL: '',
    public: {
      // Set from the image's VERSION/COMMIT build args (see Dockerfile)
      appVersion: 'dev',
      appCommit: '',
      // Imprint and privacy policy of the club - required by law on the
      // public application form (NUXT_PUBLIC_IMPRINT_URL / _PRIVACY_URL);
      // the statutes the applicant accepts (NUXT_PUBLIC_STATUTES_URL, optional)
      // Which captcha the backend uses (CAPTCHA_PROVIDER: none|altcha|turnstile):
      // only selects what the Content-Security-Policy lets through
      // (NUXT_PUBLIC_CAPTCHA_PROVIDER)
      captchaProvider: 'none',
      imprintUrl: '',
      privacyUrl: '',
      statutesUrl: '',
      // Source link in the footers and on the About page (NUXT_PUBLIC_SOURCE_URL,
      // empty: the project's repository)
      sourceUrl: '',
      // Nuxt automatically maps NUXT_PUBLIC_API_BASE_URL env var to this at runtime
      // Fallback chain: NUXT_PUBLIC_API_BASE_URL → PUBLIC_API_BASE_URL → hardcoded default
      apiBaseURL: process.env.NUXT_PUBLIC_API_BASE_URL || process.env.PUBLIC_API_BASE_URL || process.env.API_BASE_URL || 'http://localhost:8080/api',
    },
  },
  routeRules: {
    '/**': {
      headers: {
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
        'Referrer-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
      },
    },
  },
  future: {
    compatibilityVersion: 4,
  },
  compatibilityDate: '2026-01-02',
  devtools: {
    enabled: true,
  },
  css: ['~/assets/main.css', 'element-plus/theme-chalk/dark/css-vars.css'],
  modules: [
    '@nuxt/eslint',
    '@element-plus/nuxt',
    '@unocss/nuxt',
    '@nuxt/fonts',
    '@vee-validate/nuxt',
    '@pinia/nuxt',
    '@nuxtjs/color-mode',
    '@nuxtjs/i18n',
  ],
  // Element Plus's dark theme activates on `html.dark` - classSuffix: '' makes this
  // module toggle exactly that (`dark`/`light`) instead of its default `-mode` suffix.
  // storage: 'cookie' (default is localStorage) so the server can read the user's
  // preference on every request and render the correct mode immediately - with
  // localStorage, SSR has no way to know it and every fresh navigation after a
  // manual toggle re-renders in the fallback mode first, causing a hydration
  // mismatch on anything that reads colorMode.value (e.g. the header's icon).
  colorMode: {
    classSuffix: '',
    preference: 'system',
    fallback: 'light',
    storage: 'cookie',
    storageKey: 'color-mode',
  },
  // Locale is cookie-persisted (not localStorage) for the same reason as
  // colorMode above: SSR needs to know the preference on the very first
  // render, otherwise the first paint uses the fallback locale and every
  // navigation after a manual switch re-renders wrong before hydration.
  // strategy: 'no_prefix' - this is an internal admin tool with no SEO need,
  // and the existing navigateTo()/middleware calls all use absolute
  // unprefixed paths (e.g. '/login'), which no_prefix leaves untouched.
  i18n: {
    locales: [
      {
        code: 'en',
        language: 'en-US',
        files: [
          'en/common.json',
          'en/validation.json',
          'en/notify.json',
          'en/members.json',
          'en/dunning.json',
          'en/ldapUsers.json',
          'en/about.json',
          'en/login.json',
          'en/header.json',
          'en/errors.json',
          'en/application.json',
          'en/myData.json',
          'en/auditLog.json',
          'en/slack.json',
          'en/sepa.json',
          'en/instructions.json',
          'en/groups.json',
        ],
      },
      {
        code: 'de',
        language: 'de-DE',
        files: [
          'de/common.json',
          'de/validation.json',
          'de/notify.json',
          'de/members.json',
          'de/dunning.json',
          'de/ldapUsers.json',
          'de/about.json',
          'de/login.json',
          'de/header.json',
          'de/errors.json',
          'de/application.json',
          'de/myData.json',
          'de/auditLog.json',
          'de/slack.json',
          'de/sepa.json',
          'de/instructions.json',
          'de/groups.json',
        ],
      },
    ],
    defaultLocale: 'en',
    strategy: 'no_prefix',
    langDir: 'locales',
    vueI18n: './i18n.config.ts',
    detectBrowserLanguage: {
      useCookie: true,
      cookieKey: 'applica_locale',
      fallbackLocale: 'en',
    },
  },
  unocss: {
    nuxtLayers: true,
  },
  vue: {
    propsDestructure: true,
  },
})

