// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/** Photo/video/social media consent: given, withdrawn, no answer yet, or given under a bundled text and to be re-confirmed */
export type PublicationConsentState = 'given' | 'withdrawn' | 'unanswered' | 'reconfirm'
export type PublicationConsentFilter = 'all' | PublicationConsentState

type ConsentFields = {
  publicationConsentAt?: string | null
  publicationConsentWithdrawnAt?: string | null
  publicationReconfirm?: boolean
}

/** 'given' means a valid consent: one waiting for re-confirmation counts as not given */
export function publicationConsentOf(m: ConsentFields): PublicationConsentState {
  if (m.publicationConsentAt) return m.publicationReconfirm ? 'reconfirm' : 'given'
  return m.publicationConsentWithdrawnAt ? 'withdrawn' : 'unanswered'
}

export function matchesPublicationFilter(m: ConsentFields, filter: PublicationConsentFilter): boolean {
  return filter === 'all' || publicationConsentOf(m) === filter
}
