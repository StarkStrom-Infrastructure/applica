// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * SEPA mandate signature date of a member (members.sepa_mandate_signed_on).
 *
 * Source: the online application (its SEPA consent day), the entry date (paper
 * members sign when they join, so the entry date is the signature date) or a
 * correction by the board. Members paying by transfer have no mandate.
 */
export type MandateDateSource = 'application' | 'entry_date' | 'board'
export type Mandate = { sepaMandateSignedOn: string | null; sepaMandateDateSource: MandateDateSource | null }

/** Calendar day (YYYY-MM-DD) of an instant in Europe/Berlin, where the members sign */
export function berlinDay(at: Date): string {
  return at.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })
}

/** SEPA direct debit started on this day; no mandate can be older */
const SEPA_DD_START = '2009-11-02'

const DAY_MS = 24 * 60 * 60 * 1000
const NO_MANDATE: Mandate = { sepaMandateSignedOn: null, sepaMandateDateSource: null }

/** The problem with a mandate date as a message key part, or null if it is fine. One day of slack for time zones. */
export function mandateDateProblem(value: string, now = new Date()): 'invalid' | 'future' | 'tooOld' | null {
  const parsed = new Date(`${value}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return 'invalid'
  }
  if (parsed.getTime() > now.getTime() + DAY_MS) return 'future'
  if (value < SEPA_DD_START) return 'tooOld'
  return null
}

export const MANDATE_DATE_MESSAGES = {
  invalid: 'Invalid date format (YYYY-MM-DD)',
  future: 'SEPA mandate date must not be in the future',
  tooOld: `SEPA mandate date must not be before ${SEPA_DD_START}`,
} as const

/** Mandate for a new member (or one switching to direct debit) */
export function initialMandate(
  method: string | null | undefined,
  entryDate: string | null | undefined,
  given?: { signedOn: string | null | undefined; source: MandateDateSource } | null
): Mandate {
  if (method === 'transfer') return NO_MANDATE
  if (given?.signedOn) return { sepaMandateSignedOn: given.signedOn, sepaMandateDateSource: given.source }
  if (entryDate) return { sepaMandateSignedOn: entryDate, sepaMandateDateSource: 'entry_date' }
  return NO_MANDATE
}

/**
 * The mandate columns an update has to write (empty object: leave them).
 * `data` holds what the board sent; `current` the stored member.
 */
export function mandateUpdate(
  current: { paymentMethod: string; membershipStartDate: string; sepaMandateSignedOn: string | null; sepaMandateDateSource: MandateDateSource | null },
  data: { paymentMethod?: string; membershipStartDate?: string; sepaMandateSignedOn?: string | null }
): Partial<Mandate> {
  const method = data.paymentMethod ?? current.paymentMethod
  if (method === 'transfer') {
    return current.sepaMandateSignedOn || current.sepaMandateDateSource ? NO_MANDATE : {}
  }
  const entryDate = data.membershipStartDate ?? current.membershipStartDate
  if ('sepaMandateSignedOn' in data) {
    // Clearing the field goes back to the entry date
    if (!data.sepaMandateSignedOn) return initialMandate(method, entryDate)
    if (data.sepaMandateSignedOn === current.sepaMandateSignedOn) return {}
    return { sepaMandateSignedOn: data.sepaMandateSignedOn, sepaMandateDateSource: 'board' }
  }
  if (!current.sepaMandateSignedOn) return initialMandate(method, entryDate)
  // A corrected entry date moves a mandate that was derived from it
  if (current.sepaMandateDateSource === 'entry_date' && data.membershipStartDate && data.membershipStartDate !== current.sepaMandateSignedOn) {
    return { sepaMandateSignedOn: data.membershipStartDate }
  }
  return {}
}
