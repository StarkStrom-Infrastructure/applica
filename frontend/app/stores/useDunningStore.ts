import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type {
  DunningAccess,
  DunningCase,
  DunningDryRun,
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

  const previewPath = (caseId?: number): string =>
    caseId ? `/dunning/${caseId}/second/preview` : '/dunning/preview'

  /** body has memberId for a first notice; a second notice comes from its case */
  async function preview(body: DunningNoticeBody & { memberId?: number }, caseId?: number): Promise<DunningPreview> {
    return await useNuxtApp().$api<DunningPreview>(previewPath(caseId), { method: 'POST', body })
  }

  async function previewPdf(body: DunningNoticeBody & { memberId?: number }, caseId?: number): Promise<Blob> {
    return await useNuxtApp().$api<Blob>(`${previewPath(caseId)}/pdf`, {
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

  async function sendSecond(caseId: number, body: DunningNoticeBody): Promise<void> {
    await useNuxtApp().$api(`/dunning/${caseId}/second`, { method: 'POST', body })
  }

  async function setStatus(caseId: number, status: DunningStatus): Promise<void> {
    await useNuxtApp().$api(`/dunning/${caseId}`, { method: 'PATCH', body: { status } })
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
    casePdf,
  }
})
