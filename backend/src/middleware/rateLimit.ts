// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Context, Next } from 'hono'
import { StatusCodes } from 'http-status-codes'
import { logger } from '../common/logger'
import { clientIp } from '../common/clientIp'
import { isTrustedAddress, rateLimitKey } from '../common/trustedNetworks'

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
      const key = rateLimitKey(ip)
      const entry = store.get(key)

      if (!entry || now > entry.reset) {
        store.set(key, { count: 1, reset: now + windowMs })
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

/**
 * One counter for all callers: how many may pass in a window, whoever they
 * are. `take` answers 0 and counts, or the seconds until the window ends;
 * `wait` answers the same without counting. A limit of 0 turns it off.
 */
export function windowBudget(max: number, windowMs: number): { wait: () => number; take: () => number } {
  let count = 0
  let reset = 0

  const wait = (): number => {
    const now = Date.now()
    if (now > reset) {
      count = 0
      reset = now + windowMs
    }
    return max > 0 && count >= max ? Math.ceil((reset - now) / 1000) : 0
  }

  return {
    wait,
    take(): number {
      const seconds = wait()
      if (seconds === 0) count += 1
      return seconds
    },
  }
}
