<!--
  SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
  SPDX-License-Identifier: GPL-3.0-or-later
-->
<script setup lang="ts">
/**
 * The captcha in front of the public application form. Which one is shown -
 * or none at all - is decided by the backend (CAPTCHA_PROVIDER), so a
 * deployment can switch it on without a rebuild.
 *
 * Both widgets are loaded only when they are actually used: with the default
 * setting this component renders nothing and loads nothing.
 */
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'

type CaptchaConfig =
  | { provider: 'none' }
  | { provider: 'altcha'; challengeUrl: string }
  | { provider: 'turnstile'; siteKey: string }

const emit = defineEmits<{
  (e: 'update:token', value: string): void
  /** Tells the form whether a solved captcha is required before submitting */
  (e: 'update:required', value: boolean): void
}>()

const { $api } = useNuxtApp()
const { t, locale } = useI18n()

const config = shallowRef<CaptchaConfig>({ provider: 'none' })
const container = ref<HTMLElement | null>(null)
const failed = ref(false)

/** Cloudflare's widget lives on `window` once its script has loaded */
type Turnstile = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string
  remove: (id: string) => void
  reset: (id: string) => void
}
let turnstileId: string | null = null
type AltchaWidget = HTMLElement & { reset?: () => void; verify?: () => void }
let altchaWidget: AltchaWidget | null = null

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = src
    script.async = true
    script.onload = (): void => resolve()
    script.onerror = (): void => reject(new Error(`Could not load ${src}`))
    document.head.appendChild(script)
  })
}

async function mountAltcha(challengeUrl: string): Promise<void> {
  // Registers the <altcha-widget> custom element as a side effect; the two
  // languages of the portal are loaded with it
  await import('altcha/i18n/de')
  await import('altcha/i18n/en')
  await import('altcha')

  const widget = document.createElement('altcha-widget')
  // `challenge` takes either the data or, as here, the URL to fetch it from
  widget.setAttribute('challenge', challengeUrl)
  // The applicant should not have to press anything: it solves while the
  // rest of the form is being filled in
  widget.setAttribute('auto', 'onload')
  widget.setAttribute('language', locale.value)
  widget.addEventListener('statechange', (event) => {
    const detail = (event as CustomEvent<{ state: string; payload?: string }>).detail
    emit('update:token', detail.state === 'verified' && detail.payload ? detail.payload : '')
  })

  container.value?.appendChild(widget)
  altchaWidget = widget
}

async function mountTurnstile(siteKey: string): Promise<void> {
  await loadScript('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit')

  const turnstile = (window as unknown as { turnstile?: Turnstile }).turnstile
  if (!turnstile || !container.value) {
    throw new Error('Turnstile did not initialise')
  }

  turnstileId = turnstile.render(container.value, {
    sitekey: siteKey,
    callback: (token: string) => emit('update:token', token),
    'expired-callback': () => emit('update:token', ''),
    'error-callback': () => emit('update:token', ''),
  })
}

/**
 * A solved challenge works once. After a submit that failed, the token in
 * the form is spent: clear it and get a fresh one.
 */
function reset(): void {
  emit('update:token', '')
  if (altchaWidget) {
    altchaWidget.reset?.()
    altchaWidget.verify?.()
  } else if (turnstileId) {
    ;(window as unknown as { turnstile?: Turnstile }).turnstile?.reset(turnstileId)
  }
}

defineExpose({ reset })

onMounted(async () => {
  try {
    config.value = await $api<CaptchaConfig>('/membership-applications/captcha')
    emit('update:required', config.value.provider !== 'none')

    if (config.value.provider === 'altcha') {
      await mountAltcha(config.value.challengeUrl)
    } else if (config.value.provider === 'turnstile') {
      await mountTurnstile(config.value.siteKey)
    }
  } catch {
    // The form must not become unusable because a widget failed to load;
    // the backend still refuses a submission without a valid token
    failed.value = true
  }
})

onBeforeUnmount(() => {
  if (turnstileId) {
    ;(window as unknown as { turnstile?: Turnstile }).turnstile?.remove(turnstileId)
  }
})
</script>

<template>
  <div v-if="config.provider !== 'none' || failed" class="space-y-2">
    <div ref="container" />
    <small v-if="failed" class="text-[--el-color-danger]">{{ t('application.captcha.loadFailed') }}</small>
  </div>
</template>
