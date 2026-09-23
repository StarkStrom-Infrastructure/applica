import type { Context, Next } from 'hono'
import { StatusCodes } from 'http-status-codes'
import { logger } from '../common/logger'

export function limitBodySize(maxBytes = 1024 * 100): (c: Context, next: Next) => Promise<Response | void> {
  return async (c: Context, next: Next): Promise<Response | void> => {
    try {
      const lenHeader = c.req.header('content-length')
      if (lenHeader) {
        const len = parseInt(lenHeader, 10)
        if (!Number.isNaN(len) && len > maxBytes) {
          return c.json({ message: 'Payload too large' }, StatusCodes.REQUEST_TOO_LONG)
        }
      }

      // If no content-length header, we don't eagerly read the body here to
      // avoid interfering with downstream parsers. Optionally, you can read
      // and enforce a hard limit by streaming the body.

      return next()
    } catch (err) {
      logger.error('Body size limit middleware failed', { err: String(err) })
      return c.json({ message: 'Invalid request' }, StatusCodes.BAD_REQUEST)
    }
  }
}
