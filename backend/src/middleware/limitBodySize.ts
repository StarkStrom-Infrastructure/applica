// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Context, Next } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { StatusCodes } from 'http-status-codes'

/**
 * Caps the request body. Hono's bodyLimit rejects on Content-Length and, for
 * requests without one (chunked), counts the bytes of the stream as the
 * handler reads them - a missing or false header gets no request past it.
 */
export function limitBodySize(maxBytes = 1024 * 100): (c: Context, next: Next) => Promise<Response | void> {
  return bodyLimit({
    maxSize: maxBytes,
    onError: (c) => c.json({ message: 'Payload too large' }, StatusCodes.REQUEST_TOO_LONG),
  })
}
