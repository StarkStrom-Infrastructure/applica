import type { Context, Next } from 'hono'
import { StatusCodes } from 'http-status-codes'
import { logger } from '../common/logger'
import { clientIp } from '../common/clientIp'
import { isTrustedAddress } from '../common/trustedNetworks'

type Entry = { count: number; reset: number }

export function rateLimit(opts?: { windowMs?: number; max?: number; methods?: string[] }): (c: Context, next: Next) => Promise<Response | void> {
  const windowMs = opts?.windowMs ?? 60_000
  const max = opts?.max ?? 60
  const methods = opts?.methods?.map((m) => m.toUpperCase())

  // Simple in-memory store. For production, replace with Redis.
  const store = new Map<string, Entry>()

  // Periodically drop expired entries so a flood of requests with varying
  // (e.g. spoofed X-Forwarded-For) IPs can't grow this map without bound.
  const cleanupInterval = setInterval(() => {
    const now = Date.now()
    for (const [ip, entry] of store) {
      if (now > entry.reset) {
        store.delete(ip)
      }
    }
  }, windowMs)
  cleanupInterval.unref?.()

  return async (c: Context, next: Next): Promise<Response | void> => {
    try {
      // Only enforce for configured HTTP methods (if provided)
      if (methods && methods.length > 0) {
        const reqMethod = (c.req.method || '').toUpperCase()
        if (!methods.includes(reqMethod)) {
          return next()
        }
      }

      // The socket address, not a header the caller can make up - otherwise
      // every limit here is bypassed by varying X-Forwarded-For
      const ip = clientIp(c) ?? 'unknown'

      // A shared address, such as the club wifi on a registration evening,
      // is one address but many people. Counting them together would lock
      // out everyone after the first few.
      if (isTrustedAddress(ip)) {
        return next()
      }

      const now = Date.now()
      const entry = store.get(ip)

      if (!entry || now > entry.reset) {
        store.set(ip, { count: 1, reset: now + windowMs })
      } else {
        entry.count += 1
        if (entry.count > max) {
          const retryAfter = Math.ceil((entry.reset - now) / 1000)
          const headers = { 'Retry-After': String(retryAfter) }
          // Carries the address so a log watcher (e.g. CrowdSec) can act on it
          logger.warn('AUDIT: Rate limit exceeded', {
            action: 'RATE_LIMITED',
            ip,
            path: new URL(c.req.url).pathname,
            method: c.req.method,
            timestamp: new Date().toISOString(),
          })
          return c.json({ message: 'Too many requests' }, StatusCodes.TOO_MANY_REQUESTS, headers)
        }
      }

      return next()
    } catch (err) {
      logger.error('Rate limit middleware failed', { err: String(err) })
      return c.json({ message: 'Rate limit error' }, StatusCodes.INTERNAL_SERVER_ERROR)
    }
  }
}
