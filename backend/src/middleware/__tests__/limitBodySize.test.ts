// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { limitBodySize } from '../limitBodySize'

const app = new Hono()
app.post('/', limitBodySize(100), async (c) => c.json({ length: (await c.req.text()).length }))

describe('limitBodySize', () => {
  test('a small body passes', async () => {
    const res = await app.request('/', { method: 'POST', body: 'x'.repeat(50) })
    expect(res.status).toBe(200)
  })

  test('an oversized Content-Length is refused with 413', async () => {
    const res = await app.request('/', { method: 'POST', body: 'x'.repeat(500) })
    expect(res.status).toBe(413)
  })

  test('a chunked body without Content-Length is cut off on the stream', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller): void {
        controller.enqueue(new TextEncoder().encode('x'.repeat(80)))
        controller.enqueue(new TextEncoder().encode('x'.repeat(80)))
        controller.close()
      },
    })
    const res = await app.request('/', { method: 'POST', body: stream, duplex: 'half' } as RequestInit)
    expect(res.status).toBe(413)
  })
})
