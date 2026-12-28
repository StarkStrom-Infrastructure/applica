// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type {
  DunningAccess,
  DunningCase,
  DunningDryRun,
  DunningManualBody,
  ManualWarning,
  DunningNoticeBody,
  DunningPreview,
  DunningSendResult,
  DunningStatus,
} from '~/types/dunning'

export const useDunningStore = defineStore('dunning', () => {
  const logger = useLogger('DunningStore')

  const access = ref<DunningAccess>({ allowed: false })
  const cases = ref<DunningCase[]>([])
  const openCases = ref<DunningCase[]>([])
  const loading = ref(false)

  const allowed = computed(() => access.value.allowed)

  /** The open case per member, for the status column; the highest stage wins */
  const openByMember = computed(() => {
    const byMember = new Map<number, DunningCase>()
    for (const row of openCases.value) {
      const known = byMember.get(row.memberId)
      if (!known || row.stage > known.stage) byMember.set(row.memberId, row)
    }
    return byMember
  })

  async function fetchAccess(): Promise<void> {
    try {
      access.value = await useNuxtApp().$api<DunningAccess>('/dunning/access')
    } catch (err) {
      access.value = { allowed: false }
      logger.error('Failed to fetch dunning access', err)
    }
  }

  async function fetchCases(status?: DunningStatus): Promise<void> {
    loading.value = true
    try {
      cases.value = await useNuxtApp().$api<DunningCase[]>('/dunning', {
        query: status ? { status } : undefined,
      })
    } finally {
      loading.value = false
    }
  }

  async function fetchOpenCases(): Promise<void> {
    openCases.value = await useNuxtApp().$api<DunningCase[]>('/dunning', { query: { status: 'open' } })
  }

  /** 'return': the Rücklastschrift-Info, the first notice of a return-debit case */
  type NoticeKind = 'second' | 'return'
  const previewPath = (caseId?: number, kind: NoticeKind = 'second'): string =>
    caseId ? `/dunning/${caseId}/${kind === 'return' ? 'return-notice' : 'second'}/preview` : '/dunning/preview'

  /** body has memberId for a first notice; a second notice comes from its case */
  async function preview(body: DunningNoticeBody & { memberId?: number }, caseId?: number, kind?: NoticeKind): Promise<DunningPreview> {
    return await useNuxtApp().$api<DunningPreview>(previewPath(caseId, kind), { method: 'POST', body })
  }

  async function previewPdf(body: DunningNoticeBody & { memberId?: number }, caseId?: number, kind?: NoticeKind): Promise<Blob> {
    return await useNuxtApp().$api<Blob>(`${previewPath(caseId, kind)}/pdf`, {
      method: 'POST',
      body,
      responseType: 'blob',
    })
  }

  /** What a send would do now; its hash must come back with the send */
  async function dryRun(memberIds: number[], body: DunningNoticeBody): Promise<DunningDryRun> {
    return await useNuxtApp().$api<DunningDryRun>('/dunning/send/dry-run', {
      method: 'POST',
      body: { memberIds, ...body },
    })
  }

  async function sendFirst(
    memberIds: number[],
    body: DunningNoticeBody,
    confirmHash: string
  ): Promise<DunningSendResult[]> {
    const { results } = await useNuxtApp().$api<{ results: DunningSendResult[] }>('/dunning/send', {
      method: 'POST',
      body: { memberIds, confirmHash, ...body },
    })
    return results
  }

  async function sendSecond(caseId: number, body: DunningNoticeBody, kind: NoticeKind = 'second'): Promise<void> {
    await useNuxtApp().$api(`/dunning/${caseId}/${kind === 'return' ? 'return-notice' : 'second'}`, { method: 'POST', body })
  }

  async function setStatus(caseId: number, status: DunningStatus): Promise<void> {
    await useNuxtApp().$api(`/dunning/${caseId}`, { method: 'PATCH', body: { status } })
  }

  async function recordManual(memberId: number, body: DunningManualBody): Promise<ManualWarning[]> {
    const { warnings } = await useNuxtApp().$api<{ warnings: ManualWarning[] }>('/dunning/manual', { method: 'POST', body: { memberId, ...body } })
    return warnings
  }

  async function updateManual(caseId: number, body: DunningManualBody): Promise<ManualWarning[]> {
    const { warnings } = await useNuxtApp().$api<{ warnings: ManualWarning[] }>(`/dunning/${caseId}/manual`, { method: 'PUT', body })
    return warnings
  }

  async function deleteManual(caseId: number): Promise<void> {
    await useNuxtApp().$api(`/dunning/${caseId}/manual`, { method: 'DELETE' })
  }

  async function casePdf(caseId: number): Promise<Blob> {
    return await useNuxtApp().$api<Blob>(`/dunning/${caseId}/pdf`, { responseType: 'blob' })
  }

  return {
    access,
    allowed,
    cases,
    openCases,
    openByMember,
    loading,
    fetchAccess,
    fetchCases,
    fetchOpenCases,
    preview,
    previewPdf,
    dryRun,
    sendFirst,
    sendSecond,
    setStatus,
    recordManual,
    updateManual,
    deleteManual,
    casePdf,
  }
})
