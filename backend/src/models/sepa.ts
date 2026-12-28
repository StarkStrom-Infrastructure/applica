// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { z } from 'zod'
import { parseIsoDate } from '../services/sepa/targetCalendar'
import { RETURN_CODES } from '../services/sepaReturns'

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
/** One fee; far below the 11 digit limit of the file, above is a typo */
const AmountCents = z.number().int().min(1).max(100_000)
/** Remittance text; the builder transliterates and cuts it to 140 characters */
const Remittance = z.string().trim().min(1).max(140)

export const SepaRunCreate = z.object({ collectionDate: IsoDate, amountCents: AmountCents, remittanceInfo: Remittance })
export const SepaRunUpdate = z
  .object({ collectionDate: IsoDate, amountCents: AmountCents, remittanceInfo: Remittance })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' })

// Reason codes: services/sepaReturns.ts (RETURN_CODES)
export const SepaItemReturn = z.object({
  code: z.enum(RETURN_CODES),
  returnedOn: IsoDate.refine((v) => parseIsoDate(v) !== null, { message: 'Not a calendar date' }),
  /** Bank fee of the return, cents; added to what the member owes */
  feeCents: z.number().int().min(0).max(100_000).optional(),
})
