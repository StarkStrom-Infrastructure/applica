/** Photo/video/social media consent: given, withdrawn, or no answer stored yet */
export type PublicationConsentState = 'given' | 'withdrawn' | 'unanswered'
export type PublicationConsentFilter = 'all' | PublicationConsentState

export function publicationConsentOf(m: {
  publicationConsentAt?: string | null
  publicationConsentWithdrawnAt?: string | null
}): PublicationConsentState {
  if (m.publicationConsentAt) return 'given'
  return m.publicationConsentWithdrawnAt ? 'withdrawn' : 'unanswered'
}

export function matchesPublicationFilter(
  m: { publicationConsentAt?: string | null; publicationConsentWithdrawnAt?: string | null },
  filter: PublicationConsentFilter
): boolean {
  return filter === 'all' || publicationConsentOf(m) === filter
}
