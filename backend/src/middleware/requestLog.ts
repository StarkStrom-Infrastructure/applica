import type { Context, Next } from 'hono'
import { logger } from '../common/logger'
import { redactUrl } from '../common/redactUrl'

/**
 * One line per request. The URL is logged with secret query parameters
 * masked (common/redactUrl): the confirmation link and the OIDC callback
 * carry one-time secrets there, and the container log is no place for them.
 * The logger masks them as well; doing it here too keeps the intent visible
 * where the URL is logged.
 */
export function requestLog(): (c: Context, next: Next) => Promise<void> {
  return async (c: Context, next: Next): Promise<void> => {
    logger.info('incoming request', { method: c.req.method, url: redactUrl(c.req.url) })
    return next()
  }
}
