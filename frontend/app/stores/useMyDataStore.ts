// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { defineStore } from 'pinia'
import type { OwnMember, OwnMemberUpdate, PublicationConsentText } from '~/types/auth'

/** The caller's own member record (read-only, GET /me) */
export const useMyDataStore = defineStore('myData', () => {
  const logger = useLogger('MyDataStore')

  const data = ref<OwnMember | null>(null)
  /** 404: the account has no linked member record */
  const notLinked = ref(false)
  /** 409: several records carry this account's uid */
  const ambiguous = ref(false)
  const failed = ref(false)
  const loading = ref(false)

  /** optional: a missing record answers 200 null instead of 404 (no console noise for board users) */
  async function fetch(optional = false): Promise<void> {
    loading.value = true
    failed.value = false
    notLinked.value = false
    ambiguous.value = false
    try {
      data.value = await useNuxtApp().$api<OwnMember | null>('/me', optional ? { query: { optional: 'true' } } : {})
      if (!data.value) notLinked.value = true
    } catch (err) {
      data.value = null
      if ((err as { statusCode?: number })?.statusCode === 404) {
        notLinked.value = true
      } else if ((err as { statusCode?: number })?.statusCode === 409) {
        ambiguous.value = true
      } else {
        failed.value = true
        logger.error('Failed to fetch own member data', err)
      }
    } finally {
      loading.value = false
    }
  }

  /** Changes allowlisted fields of the own record (PATCH /me); throws on a 400 */
  async function update(changes: OwnMemberUpdate): Promise<void> {
    data.value = await useNuxtApp().$api<OwnMember>('/me', { method: 'PATCH', body: changes })
  }

  /** The text of the current legal-text version, as the application form shows it */
  async function fetchConsentText(): Promise<PublicationConsentText> {
    return await useNuxtApp().$api<PublicationConsentText>('/me/consent/publication/text')
  }

  /** Give (true) or withdraw (false) the photo/video/social media consent */
  async function setConsent(given: boolean): Promise<void> {
    data.value = await useNuxtApp().$api<OwnMember>('/me/consent/publication', { method: 'PUT', body: { given } })
  }

  return { data, notLinked, ambiguous, failed, loading, fetch, update, fetchConsentText, setConsent }
})
