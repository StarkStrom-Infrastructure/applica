// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Status of one member under one instruction. Pure: the caller loads the
 * instruction, the member's acknowledgements and the clock.
 *
 *   done      confirmed under the current version, still valid
 *   signed    signed under the current version, awaiting an instructor
 *   expired   confirmed under the current version, validity over
 *   outdated  only older versions were signed/confirmed: sign again
 *   open      nothing yet
 */
const INSTRUCTION_STATUSES = ['open', 'signed', 'done', 'expired', 'outdated'] as const
export type InstructionStatus = (typeof INSTRUCTION_STATUSES)[number]

export type AckLike = { id?: number; version: number; signedAt: Date; confirmedAt: Date | null; method?: string }

/** The day validity counts from: the paper date for board entries, else the confirmation */
function validFrom(a: AckLike): Date | null {
  return a.method === 'paper' ? a.signedAt : a.confirmedAt
}
export type InstructionLike = { version: number; validityMonths: number | null }

/** Adds calendar months in UTC; a 31st that does not exist moves to the month's last day */
export function addMonths(from: Date, months: number): Date {
  const result = new Date(from)
  const day = result.getUTCDate()
  result.setUTCDate(1)
  result.setUTCMonth(result.getUTCMonth() + months)
  const last = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate()
  result.setUTCDate(Math.min(day, last))
  return result
}

export function instructionStatus(
  instruction: InstructionLike,
  acks: AckLike[],
  now: Date = new Date()
): { status: InstructionStatus; validUntil: Date | null; confirmedAt: Date | null; recordId: number | null } {
  const current = acks.filter((a) => a.version === instruction.version)
  const confirmed = current
    .filter((a) => a.confirmedAt)
    .sort((a, b) => (validFrom(b) as Date).getTime() - (validFrom(a) as Date).getTime())[0]

  if (confirmed) {
    const confirmedAt = validFrom(confirmed) as Date
    const validUntil = instruction.validityMonths === null ? null : addMonths(confirmedAt, instruction.validityMonths)
    const recordId = confirmed.id ?? null
    if (validUntil === null || validUntil.getTime() > now.getTime()) return { status: 'done', validUntil, confirmedAt, recordId }
    if (!current.some((a) => !a.confirmedAt)) return { status: 'expired', validUntil, confirmedAt, recordId }
    return { status: 'signed', validUntil, confirmedAt, recordId }
  }
  const none = { validUntil: null, confirmedAt: null, recordId: null }
  if (current.length > 0) return { status: 'signed', ...none }
  if (acks.length > 0) return { status: 'outdated', ...none }
  return { status: 'open', ...none }
}
