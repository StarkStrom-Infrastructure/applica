// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { PaymentMethod } from '~/types/member'

/**
 * The payment method of a CSV row. Empty means direct debit, as for every
 * file from before the column existed; the export writes the API values,
 * and the German words are accepted for hand-made files. Anything else is
 * null, so the row is refused rather than guessed.
 */
export function parsePaymentMethod(value: string | null | undefined): PaymentMethod | null {
  const normalised = (value ?? '').trim().toLowerCase()
  if (['', 'direct_debit', 'lastschrift', 'sepa'].includes(normalised)) return 'direct_debit'
  if (['transfer', 'überweisung', 'ueberweisung'].includes(normalised)) return 'transfer'
  return null
}
