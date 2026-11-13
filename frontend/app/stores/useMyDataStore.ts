import { defineStore } from 'pinia'
import type { OwnMember } from '~/types/auth'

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

  async function fetch(): Promise<void> {
    loading.value = true
    failed.value = false
    notLinked.value = false
    ambiguous.value = false
    try {
      data.value = await useNuxtApp().$api<OwnMember>('/me')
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

  return { data, notLinked, ambiguous, failed, loading, fetch }
})
