import { defineStore } from 'pinia'
import type {
  Instruction,
  InstructionAccess,
  InstructionInput,
  Overview,
  OwnInstruction,
  PaperEntry,
  PendingConfirmation,
} from '~/types/instructions'

/** Instructions (Unterweisungen): own list and signing, confirmations, board management */
export const useInstructionsStore = defineStore('instructions', () => {
  const access = ref<InstructionAccess>({ board: false, instructor: false, viewer: false })
  const api = <T>(url: string, options: Record<string, unknown> = {}): Promise<T> => useNuxtApp().$api<T>(url, options)

  async function fetchAccess(): Promise<void> {
    try {
      access.value = await api<InstructionAccess>('/instructions/access')
    } catch {
      access.value = { board: false, instructor: false, viewer: false }
    }
  }

  const fetchOwn = (): Promise<OwnInstruction[]> => api('/me/instructions')
  const sign = (id: number, body: { version: number; signaturePng: string; signedPlace: string }): Promise<unknown> =>
    api(`/me/instructions/${id}/sign`, { method: 'POST', body })

  const fetchPending = (): Promise<PendingConfirmation[]> => api('/instructions/confirmations')
  const confirm = (id: number): Promise<unknown> => api(`/instructions/confirmations/${id}/confirm`, { method: 'POST' })
  const reject = (id: number): Promise<unknown> => api(`/instructions/confirmations/${id}/reject`, { method: 'POST' })

  const list = (): Promise<Instruction[]> => api('/instructions')
  const create = (body: InstructionInput & { name: string }): Promise<Instruction> => api('/instructions', { method: 'POST', body })
  const update = (id: number, body: InstructionInput): Promise<Instruction> => api(`/instructions/${id}`, { method: 'PUT', body })

  const fetchOverview = (missing: boolean): Promise<Overview> => api('/instructions/overview', { query: { missing: String(missing) } })

  const listAssignments = (id: number): Promise<{ memberId: number; firstName: string; lastName: string }[]> => api(`/instructions/${id}/assignments`)
  const assign = (id: number, memberId: number): Promise<unknown> => api(`/instructions/${id}/assignments`, { method: 'POST', body: { memberId } })
  const unassign = (id: number, memberId: number): Promise<unknown> => api(`/instructions/${id}/assignments/${memberId}`, { method: 'DELETE' })

  const listPaper = (memberId: number): Promise<PaperEntry[]> => api(`/instructions/members/${memberId}/paper`)
  const addPaper = (memberId: number, body: { instructionId: number; receivedOn: string; note?: string }): Promise<unknown> =>
    api(`/instructions/members/${memberId}/paper`, { method: 'POST', body })
  const updatePaper = (id: number, body: { receivedOn?: string; note?: string | null }): Promise<unknown> =>
    api(`/instructions/paper/${id}`, { method: 'PUT', body })
  const deletePaper = (id: number): Promise<unknown> => api(`/instructions/paper/${id}`, { method: 'DELETE' })

  /** The CSV (and PDF records) need the token, so they are fetched and saved as a blob */
  async function download(path: string, filename: string, query: Record<string, string> = {}): Promise<void> {
    const blob = await api<Blob>(path, { query, responseType: 'blob' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }

  return {
    access, fetchAccess, fetchOwn, sign, fetchPending, confirm, reject, list, create, update, fetchOverview,
    listAssignments, assign, unassign, listPaper, addPaper, updatePaper, deletePaper, download,
  }
})
