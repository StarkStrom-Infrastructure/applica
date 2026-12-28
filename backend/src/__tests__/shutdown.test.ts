// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { createShutdown } from '../shutdown'

function setup(opts: { stop?: (force?: boolean) => Promise<void>; graceMs?: number } = {}) {
  const events: string[] = []
  let ticks = 0
  const timer = setInterval(() => ticks++, 5)
  const shutdown = createShutdown({
    timers: [timer, null],
    server: {
      stop: opts.stop ?? (async (force) => void events.push(`stop:${force}`)),
    },
    closeDb: async () => void events.push('closeDb'),
    exit: (code) => void events.push(`exit:${code}`),
    graceMs: opts.graceMs ?? 50,
  })
  return { events, shutdown, ticks: () => ticks, timer }
}

describe('shutdown', () => {
  test('stops the jobs and the server, closes the database, exits 0', async () => {
    const { events, shutdown, ticks } = setup()
    await shutdown('SIGTERM')
    expect(events).toEqual(['stop:false', 'closeDb', 'exit:0'])
    const seen = ticks()
    await Bun.sleep(30)
    expect(ticks()).toBe(seen)
  })

  test('forces the server to close after the grace period', async () => {
    const events: string[] = []
    const { shutdown } = setup({
      graceMs: 20,
      stop: async (force) => {
        events.push(`stop:${force}`)
        if (!force) await new Promise(() => {})
      },
    })
    await shutdown('SIGINT')
    expect(events).toEqual(['stop:false', 'stop:true'])
  })

  test('a second signal is ignored', async () => {
    const { events, shutdown } = setup()
    await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')])
    expect(events.filter((e) => e.startsWith('exit'))).toEqual(['exit:0'])
  })
})
