// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
export type InstructionStatus = 'open' | 'signed' | 'done' | 'expired' | 'outdated'

export type Instruction = {
  id: number
  name: string
  description: string
  version: number
  validityMonths: number | null
  appliesToAll: boolean
  active: boolean
  sortOrder: number
  fieldIds: number[]
}

export type InstructionInput = Partial<Omit<Instruction, 'id' | 'version'>> & { bumpVersion?: boolean }

export type OwnInstruction = {
  id: number
  name: string
  description: string
  version: number
  validityMonths: number | null
  status: InstructionStatus
  signedAt: string | null
  confirmedAt: string | null
  validUntil: string | null
}

export type PendingConfirmation = {
  id: number
  memberId: number
  firstName: string
  lastName: string
  membershipNumber: string | null
  instructionId: number
  instructionName: string
  version: number
  signedPlace: string | null
  signedAt: string
}

/** recordId: the counting record, sent to the board only (PDF) */
export type OverviewCell = { status: InstructionStatus; validUntil: string | null; confirmedAt: string | null; recordId?: number | null } | null

export type Overview = {
  instructions: { id: number; name: string; version: number }[]
  rows: { memberId: number; firstName: string; lastName: string; membershipNumber: string | null; cells: Record<number, OverviewCell> }[]
}

export type PaperEntry = {
  id: number
  instructionId: number
  instructionName: string
  version: number
  receivedOn: string
  note: string | null
  recordedBy: string | null
}

export type InstructionAccess = { board: boolean; instructor: boolean; viewer: boolean }
