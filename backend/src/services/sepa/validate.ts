// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { electronicFormatIBAN, isSEPACountry, isValidBIC, isValidIBAN } from 'ibantools'
import { MAX_ID, isValidSepaIdentifier, toSepaText } from './charset'
import { isTargetBusinessDay, parseIsoDate } from './targetCalendar'
import { SepaValidationError, type Pain008Input, type SepaAddress, type SepaProblem } from './types'

const SEQUENCE_TYPES = ['FRST', 'RCUR', 'OOFF', 'FNAL']
/** Total of one file is limited to 11 digits before the comma by the schema (18 digits total) */
const MAX_AMOUNT_CENTS = 99_999_999_999

/** Normalised IBAN (no spaces, upper case) or null if unusable for SEPA */
export const normaliseSepaIban = (iban: string): string | null => {
  const electronic = electronicFormatIBAN(iban)
  if (!electronic || !isValidIBAN(electronic) || !isSEPACountry(electronic.slice(0, 2))) return null
  return electronic
}

/**
 * Creditor identifier (EPC262-08): country, 2 check digits, 3 char business
 * code, national part (max 28). The check digits cover everything but the
 * business code (ISO 7064 mod 97-10, like an IBAN).
 */
export const isValidCreditorId = (id: string): boolean => {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{3}[A-Za-z0-9]{1,28}$/.test(id)) return false
  const rearranged = `${id.slice(7)}${id.slice(0, 4)}`.toUpperCase()
  const digits = [...rearranged].map((c) => (/\d/.test(c) ? c : String(c.charCodeAt(0) - 55))).join('')
  let remainder = 0
  for (const d of digits) remainder = (remainder * 10 + Number(d)) % 97
  return remainder === 1
}

/** EU member states plus Iceland, Liechtenstein and Norway (IBAN country codes) */
const EEA = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT',
  'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO',
])

/** A SEPA IBAN from outside the EEA (GB, CH, MC, SM, VA, AD, ...): needs BIC and addresses */
export const isNonEeaSepaIban = (iban: string): boolean => {
  const normalised = normaliseSepaIban(iban)
  return !!normalised && !EEA.has(normalised.slice(0, 2))
}

const addressProblems = (address: SepaAddress | null | undefined, path: string, add: (path: string, code: string) => number): void => {
  if (!address) return
  if (toSepaText(address.town ?? '', 35) === '') add(`${path}.town`, 'empty_town')
  if (!/^[A-Z]{2}$/.test(address.country ?? '')) add(`${path}.country`, 'invalid_country')
}

const nameEmpty = (name: string): boolean => toSepaText(name ?? '', 70) === ''

export const validatePain008 = (input: Pain008Input): SepaProblem[] => {
  const problems: SepaProblem[] = []
  const add = (path: string, code: string): number => problems.push({ path, code })

  if (!isValidSepaIdentifier(input.msgId)) add('msgId', 'invalid_identifier')
  if (!(input.createdAt instanceof Date) || Number.isNaN(input.createdAt.getTime())) add('createdAt', 'invalid_date')
  if (nameEmpty(input.initiatingPartyName)) add('initiatingPartyName', 'empty_name')

  if (nameEmpty(input.creditor.name)) add('creditor.name', 'empty_name')
  if (!normaliseSepaIban(input.creditor.iban)) add('creditor.iban', 'invalid_iban')
  if (input.creditor.bic && !isValidBIC(input.creditor.bic)) add('creditor.bic', 'invalid_bic')
  if (!isValidCreditorId(input.creditor.creditorId)) add('creditor.creditorId', 'invalid_creditor_id')
  addressProblems(input.creditor.address, 'creditor.address', add)
  if (!input.creditor.address && input.transactions.some((tx) => isNonEeaSepaIban(tx.debtor.iban))) {
    add('creditor.address', 'required_non_eea')
  }

  if (!parseIsoDate(input.collectionDate)) add('collectionDate', 'invalid_date')
  else if (!isTargetBusinessDay(input.collectionDate)) add('collectionDate', 'not_target_business_day')

  if (input.localInstrument && input.localInstrument !== 'CORE') add('localInstrument', 'unsupported')
  if (input.sequenceType && !SEQUENCE_TYPES.includes(input.sequenceType)) add('sequenceType', 'invalid_sequence_type')
  if (input.transactions.length === 0) add('transactions', 'empty')

  const seenEndToEnd = new Set<string>()
  input.transactions.forEach((tx, i) => {
    const p = `transactions[${i}]`
    if (!isValidSepaIdentifier(tx.endToEndId, MAX_ID)) add(`${p}.endToEndId`, 'invalid_identifier')
    else if (seenEndToEnd.has(tx.endToEndId)) add(`${p}.endToEndId`, 'duplicate')
    seenEndToEnd.add(tx.endToEndId)
    if (!Number.isSafeInteger(tx.amountCents) || tx.amountCents <= 0) add(`${p}.amountCents`, 'invalid_amount')
    else if (tx.amountCents > MAX_AMOUNT_CENTS) add(`${p}.amountCents`, 'amount_too_large')
    if (!isValidSepaIdentifier(tx.mandateId, MAX_ID)) add(`${p}.mandateId`, 'invalid_identifier')
    if (!parseIsoDate(tx.mandateSignedOn)) add(`${p}.mandateSignedOn`, 'invalid_date')
    if (nameEmpty(tx.debtor.name)) add(`${p}.debtor.name`, 'empty_name')
    if (!normaliseSepaIban(tx.debtor.iban)) add(`${p}.debtor.iban`, 'invalid_iban')
    if (tx.debtor.bic && !isValidBIC(tx.debtor.bic)) add(`${p}.debtor.bic`, 'invalid_bic')
    addressProblems(tx.debtor.address, `${p}.debtor.address`, add)
    if (isNonEeaSepaIban(tx.debtor.iban)) {
      if (!tx.debtor.bic) add(`${p}.debtor.bic`, 'required_non_eea')
      if (!tx.debtor.address) add(`${p}.debtor.address`, 'required_non_eea')
    }
    if (tx.amendment?.originalIban && !normaliseSepaIban(tx.amendment.originalIban)) {
      add(`${p}.amendment.originalIban`, 'invalid_iban')
    }
  })
  return problems
}

export const assertValidPain008 = (input: Pain008Input): void => {
  const problems = validatePain008(input)
  if (problems.length > 0) throw new SepaValidationError(problems)
}
