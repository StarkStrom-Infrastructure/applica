// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { requestLog } from '../requestLog'

// Obviously fake, and low in entropy so secret scanners don't flag it
const TOKEN = 'not-a-real-token'

/** Sends one request through the middleware and returns the lines it logged */
async function logged(path: string, method = 'GET'): Promise<string[]> {
  const app = new Hono().basePath('/api')
  app.use(requestLog())
  app.all('*', (c) => c.text('ok'))

  const lines: string[] = []
  const original = console.log
  console.log = (out: string): void => {
    lines.push(out)
  }
  try {
    await app.request(`http://portal.example.org${path}`, { method })
  } finally {
    console.log = original
  }
  return lines
}

describe('request log', () => {
  test('the confirmation token never reaches the line', async () => {
    const [line] = await logged(`/api/membership-applications/confirm?token=${TOKEN}`)

    expect(line).toBeDefined()
    expect(line).not.toContain(TOKEN)

    const entry = JSON.parse(line!)
    expect(entry.message).toBe('incoming request')
    expect(entry.meta.method).toBe('GET')
    expect(entry.meta.url).toBe('http://portal.example.org/api/membership-applications/confirm?token=[redacted]')
  })

  // The status route, opened by the confirmation page
  test('nor does it on the status route', async () => {
    const [line] = await logged(`/api/membership-applications/confirm/status?token=${TOKEN}`, 'HEAD')

    expect(line).not.toContain(TOKEN)
    expect(JSON.parse(line!).meta.url).toContain('/confirm/status?token=[redacted]')
  })

  test('the OIDC callback keeps its path, loses code and state', async () => {
    const [line] = await logged('/api/auth/oidc/callback?code=c0de-value&state=st4te-value')

    expect(line).not.toContain('c0de-value')
    expect(line).not.toContain('st4te-value')
    expect(JSON.parse(line!).meta.url).toBe('http://portal.example.org/api/auth/oidc/callback?code=[redacted]&state=[redacted]')
  })

  test('path and ordinary parameters stay readable', async () => {
    const [line] = await logged('/api/membership-applications?status=pending')

    expect(JSON.parse(line!).meta.url).toBe('http://portal.example.org/api/membership-applications?status=pending')
  })
})
