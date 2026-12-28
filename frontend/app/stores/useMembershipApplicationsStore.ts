// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { Member } from '~/types/member'
import type {
  MembershipApplication,
  MembershipApplicationDetail,
  MembershipApplicationStatus,
} from '~/types/membershipApplication'

export const useMembershipApplicationsStore = defineStore('membershipApplications', () => {
  const logger = useLogger('MembershipApplicationsStore')

  const applications = ref<MembershipApplication[]>([])
  const pendingCount = ref(0)
  const loading = ref(false)

  async function fetchApplications(status?: MembershipApplicationStatus): Promise<void> {
    loading.value = true
    try {
      applications.value = await useNuxtApp().$api<MembershipApplication[]>('/membership-applications', {
        query: status ? { status } : undefined,
      })
      pendingCount.value = applications.value.filter((a) => a.status === 'pending').length
    } catch (err) {
      logger.error('Failed to fetch membership applications', err)
      throw err
    } finally {
      loading.value = false
    }
  }

  /** Only the number of waiting applications, for the badge in the header */
  async function fetchPendingCount(): Promise<void> {
    try {
      const { pending } = await useNuxtApp().$api<{ pending: number }>('/membership-applications/count')
      pendingCount.value = pending
    } catch (err) {
      logger.error('Failed to fetch the number of pending applications', err)
    }
  }

  async function fetchApplication(id: number): Promise<MembershipApplicationDetail> {
    return await useNuxtApp().$api<MembershipApplicationDetail>(`/membership-applications/${id}`)
  }

  async function acceptApplication(id: number, membershipStartDate: string): Promise<Member> {
    return await useNuxtApp().$api<Member>(`/membership-applications/${id}/accept`, {
      method: 'POST',
      body: { membershipStartDate },
    })
  }

  async function rejectApplication(id: number, reason: string): Promise<void> {
    await useNuxtApp().$api(`/membership-applications/${id}/reject`, {
      method: 'POST',
      body: { reason },
    })
  }

  async function resendConfirmation(id: number): Promise<void> {
    await useNuxtApp().$api(`/membership-applications/${id}/resend-confirmation`, { method: 'POST' })
  }

  async function deleteApplication(id: number): Promise<void> {
    await useNuxtApp().$api(`/membership-applications/${id}`, { method: 'DELETE' })
    applications.value = applications.value.filter((a) => a.id !== id)
  }

  async function downloadPdf(id: number): Promise<Blob> {
    return await useNuxtApp().$api<Blob>(`/membership-applications/${id}/pdf`, { responseType: 'blob' })
  }

  return {
    applications,
    pendingCount,
    loading,
    fetchApplications,
    fetchPendingCount,
    fetchApplication,
    acceptApplication,
    rejectApplication,
    resendConfirmation,
    deleteApplication,
    downloadPdf,
  }
})
