// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test } from 'bun:test'

type Hook = (html: Record<string, string[]>, context: { event: object }) => void

test('rendered pages carry a CSP nonce and are not stored by caches', async () => {
  const headers: Record<string, string> = {}
  Object.assign(globalThis, {
    defineNitroPlugin: (plugin: unknown) => plugin,
    useRuntimeConfig: () => ({ public: { apiBaseURL: 'https://api.example.org/api', captchaProvider: 'none' } }),
    setResponseHeader: (_event: object, name: string, value: string) => {
      headers[name] = value
    },
  })
  const { default: plugin } = await import('../server/plugins/securityHeaders')
  let render!: Hook
  ;(plugin as unknown as (app: object) => void)({ hooks: { hook: (_name: string, hook: Hook) => void (render = hook) } })

  const html = { head: [], bodyPrepend: [], body: [], bodyAppend: ['<script>window.__NUXT__={}</script>'] }
  render(html, { event: {} })

  const nonce = headers['Content-Security-Policy']?.match(/'nonce-([^']+)'/)?.[1]
  expect(html.bodyAppend[0]).toStartWith(`<script nonce="${nonce}">`)
  // the page state holds the session token and, on some pages, personal data
  expect(headers['Cache-Control']).toBe('no-store')
})
