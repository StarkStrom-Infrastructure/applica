// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Context, Next } from 'hono'
import { runWithRequestId } from '../common/requestContext'

export function requestIdMiddleware(headerName = 'x-request-id'): (c: Context, next: Next) => Promise<void> {
  return async (c: Context, next: Next): Promise<void> => {
    // try to use incoming header, otherwise generate a short id
    const incoming = c.req.header(headerName)
    const id = incoming || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`

    // store on context for handlers and middleware
    try {
      c.set('requestId', id)
    } catch {
      // ignore if context doesn't support set
    }

    // also expose as response header
    c.header(headerName, id)

    return runWithRequestId(id, next)
  }
}
