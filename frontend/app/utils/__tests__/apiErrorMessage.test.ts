// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { apiErrorMessage } from '../apiErrorMessage'

describe('apiErrorMessage', () => {
  test('returns the backend message, never the request line', () => {
    const err = Object.assign(new Error('[DELETE] "http://localhost/api/members/1": 409 Conflict'), { data: { message: 'still linked' } })
    expect(apiErrorMessage(err)).toBe('still linked')
    expect(apiErrorMessage(new Error('[GET] "http://localhost/api/x?search=a": 500'))).toBeUndefined()
    expect(apiErrorMessage({ data: {} })).toBeUndefined()
  })
})
