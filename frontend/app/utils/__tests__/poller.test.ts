// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { createPoller } from '../poller'

describe('createPoller', () => {
  test('runs the latest step once, and nothing after dispose', async () => {
    const ran: string[] = []
    const poller = createPoller(1)
    poller.schedule(() => ran.push('replaced'))
    poller.schedule(() => ran.push('latest'))
    await Bun.sleep(10)
    poller.dispose()
    poller.schedule(() => ran.push('after dispose'))
    await Bun.sleep(10)
    expect(ran).toEqual(['latest'])
  })
})
