// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { logger } from './common/logger'

type Stoppable = { stop: (closeActive?: boolean) => Promise<void> | void }

export type ShutdownDeps = {
  /** Interval timers of the background jobs */
  timers: (NodeJS.Timeout | null)[]
  server: Stoppable
  closeDb: () => Promise<void>
  exit: (code: number) => void
  /** How long running requests may take before they are cut off */
  graceMs?: number
}

/**
 * Handler for SIGTERM/SIGINT: stop the jobs, stop accepting requests, give
 * running ones `graceMs` to finish, close the database pools, exit 0.
 * Runs once; a second signal while it runs is ignored.
 */
export function createShutdown(deps: ShutdownDeps): (signal: string) => Promise<void> {
  const graceMs = deps.graceMs ?? 10_000
  let running = false

  return async (signal: string): Promise<void> => {
    if (running) return
    running = true
    logger.info('Shutting down', { signal })

    for (const timer of deps.timers) if (timer) clearInterval(timer)

    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      // stop() without force resolves once the open requests are done
      const drained = Promise.resolve(deps.server.stop(false))
      const timedOut = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), graceMs)
      })
      if ((await Promise.race([drained.then(() => 'drained' as const), timedOut])) === 'timeout') {
        logger.warn('Requests still running after the grace period, closing them', { graceMs })
        await deps.server.stop(true)
      }
    } catch (err) {
      logger.error('Stopping the server failed', { err: String(err) })
    } finally {
      clearTimeout(timer)
    }

    try {
      await deps.closeDb()
    } catch (err) {
      logger.error('Closing the database failed', { err: String(err) })
    }
    deps.exit(0)
  }
}
