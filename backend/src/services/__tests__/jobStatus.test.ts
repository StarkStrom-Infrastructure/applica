// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, test } from 'bun:test'
import { getJobStatus, isStale, recordRun, registerJob, resetJobStatus } from '../jobStatus'

beforeEach(resetJobStatus)

describe('job status', () => {
  test('unregistered jobs are never stale and ignore runs', () => {
    recordRun('retention', true)
    expect(getJobStatus('retention')).toBeUndefined()
    expect(isStale('retention')).toBe(false)
  })

  test('records runs, successes and errors', () => {
    registerJob('retention', 1000, 0)
    recordRun('retention', false, 100)
    expect(getJobStatus('retention')).toMatchObject({ lastRunAt: 100, lastOkAt: null, lastError: true })
    recordRun('retention', true, 200)
    expect(getJobStatus('retention')).toMatchObject({ lastRunAt: 200, lastOkAt: 200, lastError: false })
    recordRun('retention', false, 300)
    expect(getJobStatus('retention')).toMatchObject({ lastRunAt: 300, lastOkAt: 200, lastError: true })
  })

  test('stale after twice the interval without a success, counted from start at first', () => {
    registerJob('retention', 1000, 0)
    expect(isStale('retention', 2000)).toBe(false)
    expect(isStale('retention', 2001)).toBe(true)
    recordRun('retention', true, 2500)
    expect(isStale('retention', 4500)).toBe(false)
    expect(isStale('retention', 4501)).toBe(true)
  })
})
