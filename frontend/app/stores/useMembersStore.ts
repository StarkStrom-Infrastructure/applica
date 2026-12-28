// SPDX-FileCopyrightText: 2025-2026 GoliathLabs and contributors <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-only
import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { Member, MemberCreate, MemberUpdate, MemberFilter, MemberStats } from '../types/member'

// Failed requests are logged by the API plugin, without bodies or query strings
export const useMembersStore = defineStore('members', () => {
  const members = ref<Member[]>([])
  const stats = ref<MemberStats | null>(null)
  const loading = ref(false)

  const replaceMember = (updated: Member): Member => {
    const index = members.value.findIndex(m => m.id === updated.id)
    if (index !== -1) {
      members.value[index] = updated
    }
    return updated
  }

  async function fetchMembers(filter?: MemberFilter): Promise<void> {
    loading.value = true
    try {
      const params = new URLSearchParams()
      if (filter?.search) params.append('search', filter.search)
      if (filter?.membershipType) params.append('membershipType', filter.membershipType)
      if (filter?.isActive !== undefined) params.append('isActive', String(filter.isActive))
      if (filter?.limit) params.append('limit', String(filter.limit))

      const url = `/members${params.size > 0 ? '?' + params.toString() : ''}`
      members.value = await useNuxtApp().$api<Member[]>(url)
    } finally {
      loading.value = false
    }
  }

  async function fetchStats(): Promise<void> {
    stats.value = await useNuxtApp().$api<MemberStats>('/members/stats')
  }

  async function createMember(data: MemberCreate): Promise<Member> {
    const created: Member = await useNuxtApp().$api('/members', {
      method: 'POST',
      body: data
    })
    members.value.push(created)
    return created
  }

  async function updateMember(id: number, data: MemberUpdate): Promise<Member> {
    return replaceMember(await useNuxtApp().$api<Member>(`/members/${id}`, {
      method: 'PUT',
      body: data
    }))
  }

  async function terminateMembership(id: number, endDate: string): Promise<Member> {
    return replaceMember(await useNuxtApp().$api<Member>(`/members/${id}/terminate`, {
      method: 'POST',
      body: { endDate }
    }))
  }

  async function generateTerminationPdf(id: number): Promise<Blob> {
    return await useNuxtApp().$api<Blob>(`/members/${id}/terminate/pdf`, { responseType: 'blob' })
  }

  async function deleteMember(id: number): Promise<void> {
    await useNuxtApp().$api(`/members/${id}`, {
      method: 'DELETE'
    })
    members.value = members.value.filter(m => m.id !== id)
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
    return await useNuxtApp().$api<{ uid: string; password: string }>(`/members/${id}/create-ldap-user`, {
      method: 'POST',
    })
  }

  return {
    members,
    stats,
    loading,
    fetchMembers,
    fetchStats,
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
