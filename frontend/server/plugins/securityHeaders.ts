// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
// Content-Security-Policy for the rendered pages. Nuxt emits a few inline
// scripts (import map, colour-mode bootstrap, runtime config), so every
// <script> of a response gets a fresh nonce instead of 'unsafe-inline'.
// The static headers (Permissions-Policy etc.) are routeRules in nuxt.config.ts.
import { randomBytes } from 'node:crypto'

export function buildCsp(nonce: string, apiBaseURL: string, captcha: string): string {
  let apiOrigin = ''
  try {
    apiOrigin = new URL(apiBaseURL).origin
  } catch {
    // relative API URL: same origin, covered by 'self'
  }

  const script = ["'self'", `'nonce-${nonce}'`]
  const worker = ["'self'"]
  let frame = "'none'"
  if (captcha === 'altcha') {
    // ALTCHA solves its proof of work in a blob: web worker (WebAssembly)
    script.push("'wasm-unsafe-eval'")
    worker.push('blob:')
  }
  if (captcha === 'turnstile') {
    script.push('https://challenges.cloudflare.com')
    frame = 'https://challenges.cloudflare.com'
  }

  return [
    "default-src 'self'",
    `script-src ${script.join(' ')}`,
    // Element Plus sets inline style attributes
    "style-src 'self' 'unsafe-inline'",
    `img-src ${["'self'", 'data:', 'blob:', apiOrigin].filter(Boolean).join(' ')}`,
    "font-src 'self' data:",
    `connect-src ${["'self'", apiOrigin].filter(Boolean).join(' ')}`,
    `worker-src ${worker.join(' ')}`,
    `frame-src ${frame}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}

export default defineNitroPlugin((nitroApp) => {
  if (import.meta.dev) return

  nitroApp.hooks.hook('render:html', (html, { event }) => {
    const config = useRuntimeConfig(event)
    const nonce = randomBytes(16).toString('base64')
    const addNonce = (parts: string[]): string[] =>
      parts.map((part) => part.replace(/<script(?![^>]*\snonce=)/g, `<script nonce="${nonce}"`))

    html.head = addNonce(html.head)
    html.bodyPrepend = addNonce(html.bodyPrepend)
    html.body = addNonce(html.body)
    html.bodyAppend = addNonce(html.bodyAppend)

    setResponseHeader(
      event,
      'Content-Security-Policy',
      buildCsp(nonce, String(config.public.apiBaseURL || ''), String(config.public.captchaProvider || 'none')),
    )
    // The page state holds the session token and, on some pages, personal data
    setResponseHeader(event, 'Cache-Control', 'no-store')
  })
})
