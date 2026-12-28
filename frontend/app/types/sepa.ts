// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
export type SepaRunStatus = 'draft' | 'prenotified' | 'exported' | 'cancelled'

export type SepaRun = {
  id: number
  createdBy: string
  createdAt: string
  collectionDate: string
  remittanceInfo: string
  status: SepaRunStatus
  msgId: string
  itemCount: number
  totalCents: number
  exportedAt: string | null
  xmlSha256: string | null
  /** A mail worker is running for this run */
  prenotifying?: boolean
}

export type SepaRunItem = {
  id: number
  /** null once the member was deleted */
  memberId: number | null
  membershipNumber: string | null
  name: string
  amountCents: number
  mandateRef: string
  mandateSignedOn: string
  endToEndId: string
  prenotifiedAt: string | null
  prenotificationError: string | null
  /** Taken out after its notice: not exported */
  removedAt: string | null
  /** 'returned' once the board entered a return debit */
  returnStatus: string | null
  returnCode: string | null
  returnedOn: string | null
  returnFeeCents: number | null
  returnedAt: string | null
  dunningCaseId: number | null
}

/** Collected = debited minus returned (bank fees are not part of it) */
export type SepaRunSummary = {
  debitedCents: number
  returnedCount: number
  returnedCents: number
  returnFeeCents: number
  collectedCents: number
}

export const SEPA_RETURN_CODES = ['AC01', 'AC04', 'AC06', 'AG01', 'AM04', 'AM05', 'BE05', 'MD01', 'MD06', 'MS02', 'MS03', 'RC01', 'SL01'] as const

export type SepaExcluded = { memberId: number; name: string; membershipNumber: string | null; reasons: string[] }

export type SepaRunDetail = { run: SepaRun; items: SepaRunItem[]; excluded: SepaExcluded[]; summary: SepaRunSummary }

export type SepaSettings = {
  configured: boolean
  prenotificationDays: number
  defaultAmountCents: number
  defaultRemittance: string
  creditorId: string | null
}

