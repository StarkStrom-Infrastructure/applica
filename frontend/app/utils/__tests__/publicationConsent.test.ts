// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { matchesPublicationFilter, publicationConsentOf } from '../publicationConsent'

const given = { publicationConsentAt: '2026-01-01T10:00:00Z', publicationConsentWithdrawnAt: null }
const withdrawn = { publicationConsentAt: null, publicationConsentWithdrawnAt: '2026-02-01T10:00:00Z' }
const unanswered = { publicationConsentAt: null, publicationConsentWithdrawnAt: null }

describe('publicationConsentOf', () => {
  test('tells given, withdrawn and unanswered apart', () => {
    expect(publicationConsentOf(given)).toBe('given')
    expect(publicationConsentOf(withdrawn)).toBe('withdrawn')
    expect(publicationConsentOf(unanswered)).toBe('unanswered')
    expect(publicationConsentOf({})).toBe('unanswered')
  })
})

describe('matchesPublicationFilter', () => {
  test('all matches everybody, the others only their state', () => {
    for (const m of [given, withdrawn, unanswered]) expect(matchesPublicationFilter(m, 'all')).toBe(true)
    expect(matchesPublicationFilter(given, 'given')).toBe(true)
    expect(matchesPublicationFilter(withdrawn, 'given')).toBe(false)
    expect(matchesPublicationFilter(unanswered, 'withdrawn')).toBe(false)
    expect(matchesPublicationFilter(unanswered, 'unanswered')).toBe(true)
  })
})

describe('re-confirmation', () => {
  const stale = { ...given, publicationReconfirm: true }
  test('a consent to be re-confirmed is not given', () => {
    expect(publicationConsentOf(stale)).toBe('reconfirm')
    expect(matchesPublicationFilter(stale, 'given')).toBe(false)
    expect(matchesPublicationFilter(stale, 'reconfirm')).toBe(true)
  })
})
