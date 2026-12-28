// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { escapeHtml, bilingual, type MailContent } from './emailService'
import { interpolate } from '../i18n/interpolate'
import dePre from '../i18n/locales/de/sepa.json'
import enPre from '../i18n/locales/en/sepa.json'

export type Prenotification = {
  firstName: string
  amountCents: number
  /** YYYY-MM-DD */
  collectionDate: string
  mandateRef: string
  creditorId: string
  creditorName: string
  /** Masked, e.g. DE89**************3000 */
  iban: string
  remittance: string
}

const euro = (cents: number, decimal: ',' | '.'): string => `${Math.floor(cents / 100)}${decimal}${String(cents % 100).padStart(2, '0')} EUR`
const germanDate = (iso: string): string => iso.split('-').reverse().join('.')

const fill = (copy: MailContent, values: Record<string, string>): MailContent => {
  const params: Record<string, string> = {}
  for (const [key, value] of Object.entries(values)) {
    params[key] = value
    params[`safe${key[0]?.toUpperCase()}${key.slice(1)}`] = escapeHtml(value)
  }
  return { subject: interpolate(copy.subject, params), text: interpolate(copy.text, params), html: interpolate(copy.html, params) }
}

/** The pre-notification mail (SEPA Core, 14 days or as configured before the collection), German and English in one */
export const composePrenotification = (p: Prenotification): MailContent => {
  const common = { firstName: p.firstName, mandateRef: p.mandateRef, creditorId: p.creditorId, creditorName: p.creditorName, iban: p.iban, remittance: p.remittance }
  return bilingual(
    fill(dePre.prenotification, { ...common, amount: euro(p.amountCents, ','), collectionDate: germanDate(p.collectionDate) }),
    fill(enPre.prenotification, { ...common, amount: euro(p.amountCents, '.'), collectionDate: p.collectionDate })
  )
}
