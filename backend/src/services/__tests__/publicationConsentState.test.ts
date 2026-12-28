// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { publicationConsentState } from '../memberService'

describe('publicationConsentState', () => {
  test('given wins, then withdrawn, else unanswered', () => {
    const now = new Date()
    expect(publicationConsentState({ publicationConsentAt: now, publicationConsentWithdrawnAt: null })).toBe('given')
    expect(publicationConsentState({ publicationConsentAt: null, publicationConsentWithdrawnAt: now })).toBe('withdrawn')
    expect(publicationConsentState({ publicationConsentAt: null, publicationConsentWithdrawnAt: null })).toBe('unanswered')
  })
})
