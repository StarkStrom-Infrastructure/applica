import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type { Member, MemberCreate, MemberUpdate, MemberFilter, MemberStats } from '../types/member'

export const useMembersStore = defineStore('members', () => {
  const logger = useLogger('MembersStore')

  // State
  const members = ref<Member[]>([])
  const stats = ref<MemberStats | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  // Computed
  const memberCount = computed(() => stats.value?.activeMembers || 0)

  // Actions

  const summarizeMemberCreatePayload = (data: MemberCreate): Record<string, unknown> => ({
    membershipNumber: data.membershipNumber,
    membershipType: data.membershipType,
    hasUniversityEmail: Boolean(data.emailUniversity),
    hasPrivateEmail: Boolean(data.emailPrivate),
    hasPhoneMobile: Boolean(data.phoneMobile),
    hasIban: Boolean(data.iban),
    courseId: data.courseId,
    courseOther: data.courseOther,
    fieldsCount: Array.isArray(data.fields) ? data.fields.length : 0,
  })

  // Fields that must never be written to logs, even inside a raw API error body
  const SENSITIVE_LOG_FIELDS = new Set(['iban', 'bic', 'userPassword', 'password'])

  const redactSensitiveFields = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(redactSensitiveFields)
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, v]) =>
          SENSITIVE_LOG_FIELDS.has(key) ? [key, '[redacted]'] : [key, redactSensitiveFields(v)]
        )
      )
    }
    return value
  }

  const getApiErrorDetails = (err: unknown): Record<string, unknown> => {
    const fallbackMessage = err instanceof Error ? err.message : 'Unknown API error'
    const statusCode = (err as any)?.response?.status
    const statusMessage = (err as any)?.response?.statusText
    const data = (err as any)?.data

    const validationErrors = Array.isArray(data?.errors)
      ? data.errors.map((issue: any) => ({
          path: issue?.path || '',
          message: issue?.message || 'Invalid value',
          code: issue?.code || 'invalid',
        }))
      : undefined

    const requestId = data?.requestId || (err as any)?.response?.headers?.get?.('x-request-id')

    return {
      message: fallbackMessage,
      statusCode,
      statusMessage,
      requestId,
      validationErrors,
      rawData: redactSensitiveFields(data),
    }
  }

  async function fetchMembers(filter?: MemberFilter): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const params = new URLSearchParams()
      if (filter?.search) params.append('search', filter.search)
      if (filter?.membershipType) params.append('membershipType', filter.membershipType)
      if (filter?.isActive !== undefined) params.append('isActive', String(filter.isActive))
      if (filter?.limit) params.append('limit', String(filter.limit))

      const url = `/members${params.size > 0 ? '?' + params.toString() : ''}`
      members.value = await useNuxtApp().$api<Member[]>(url)
    } catch (err) {
      error.value = err instanceof Error ? err.message : 'Failed to fetch members'
      logger.error('Error fetching members', error.value)
      throw err
    } finally {
      loading.value = false
    }
  }

  async function fetchStats(): Promise<void> {
    try {
      stats.value = await useNuxtApp().$api<MemberStats>('/members/stats')
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch member stats'
      logger.error('Error fetching stats', message)
      throw err
    }
  }

  async function fetchMemberById(id: number): Promise<Member> {
    try {
      return await useNuxtApp().$api<Member>(`/members/${id}`)
    } catch (err) {
      const message = err instanceof Error ? err.message : `Failed to fetch member ${id}`
      logger.error('Error fetching member', message)
      throw err
    }
  }

  async function createMember(data: MemberCreate): Promise<Member> {
    try {
      logger.info('Creating member request started', summarizeMemberCreatePayload(data))
      const newMember: Member = await useNuxtApp().$api('/members', {
        method: 'POST',
        body: data
      })
      members.value.push(newMember)
      logger.info('Creating member request succeeded', { id: newMember.id, membershipNumber: newMember.membershipNumber })
      return newMember
    } catch (err) {
      const details = getApiErrorDetails(err)
      logger.error('Creating member request failed', {
        ...details,
        payload: summarizeMemberCreatePayload(data),
      })
      throw err
    }
  }

  async function updateMember(id: number, data: MemberUpdate): Promise<Member> {
    try {
      const updated: Member = await useNuxtApp().$api(`/members/${id}`, {
        method: 'PUT',
        body: data
      })
      const index = members.value.findIndex(m => m.id === id)
      if (index !== -1) {
        members.value[index] = updated
      }
      return updated
    } catch (err) {
      const message = err instanceof Error ? err.message : `Failed to update member ${id}`
      logger.error('Error updating member', message)
      throw err
    }
  }

  async function terminateMembership(id: number, endDate: string): Promise<Member> {
    try {
      const updated: Member = await useNuxtApp().$api(`/members/${id}/terminate`, {
        method: 'POST',
        body: { endDate }
      })
      const index = members.value.findIndex(m => m.id === id)
      if (index !== -1) {
        members.value[index] = updated
      }
      return updated
    } catch (err) {
      const message = err instanceof Error ? err.message : `Failed to terminate membership for ${id}`
      logger.error('Error terminating membership', message)
      throw err
    }
  }

  async function generateTerminationPdf(id: number): Promise<Blob> {
    const doc: Blob = await useNuxtApp().$api(`/members/${id}/terminate/pdf`, {
      method: 'GET',
      responseType: 'blob'
    })
    return doc
  }

  async function deleteMember(id: number): Promise<void> {
    try {
      await useNuxtApp().$api(`/members/${id}`, {
        method: 'DELETE'
      })
      members.value = members.value.filter(m => m.id !== id)
    } catch (err) {
      const message = err instanceof Error ? err.message : `Failed to delete member ${id}`
      logger.error('Error deleting member', message)
      throw err
    }
  }

  // confirmCount must equal ids.length - the backend rejects the request
  // otherwise, as a guard against sending more members than were confirmed
  async function bulkTerminateMemberships(
    ids: number[],
    endDate: string,
    confirmCount: number
  ): Promise<{ terminated: number; skippedIds: number[] }> {
    return await useNuxtApp().$api('/members/bulk-terminate', {
      method: 'POST',
      body: { ids, endDate, confirmCount },
    })
  }

  async function bulkDeleteMembers(
    ids: number[],
    confirmCount: number
  ): Promise<{ deleted: number; failed: Array<{ id: number; error: string }> }> {
    const result = await useNuxtApp().$api<{ deleted: number; failed: Array<{ id: number; error: string }> }>(
      '/members/bulk-delete',
      { method: 'POST', body: { ids, confirmCount } }
    )
    const failedIds = new Set(result.failed.map((f) => f.id))
    members.value = members.value.filter((m) => !ids.includes(m.id) || failedIds.has(m.id))
    return result
  }

  async function createLdapUserForMember(id: number): Promise<{ uid: string; password: string }> {
    try {
      logger.info('Creating LDAP user for member', { memberId: id })
      const result = await useNuxtApp().$api<{ uid: string; password: string }>(`/members/${id}/create-ldap-user`, {
        method: 'POST',
      })
      logger.info('LDAP user created for member', {
        memberId: id,
        uid: result?.uid,
      })
      return result
    } catch (err) {
      const details = getApiErrorDetails(err)
      logger.error('Creating LDAP user for member failed', {
        ...details,
        memberId: id,
      })
      throw err
    }
  }

  return {
    members,
    stats,
    loading,
    error,
    memberCount,
    fetchMembers,
    fetchStats,
    fetchMemberById,
    createMember,
    updateMember,
    terminateMembership,
    generateTerminationPdf,
    deleteMember,
    createLdapUserForMember,
    bulkTerminateMemberships,
    bulkDeleteMembers,
  }
})
