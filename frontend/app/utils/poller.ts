// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
export type Poller = {
  /** Runs `step` after the delay, replacing what was scheduled before */
  schedule: (step: () => void) => void
  stop: () => void
  /** For unmounting: a request still on its way must not start the timer again */
  dispose: () => void
}

export function createPoller(delayMs: number): Poller {
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  const stop = (): void => clearTimeout(timer)
  return {
    schedule: (step) => {
      stop()
      if (!disposed) timer = setTimeout(step, delayMs)
    },
    stop,
    dispose: () => {
      disposed = true
      stop()
    },
  }
}
