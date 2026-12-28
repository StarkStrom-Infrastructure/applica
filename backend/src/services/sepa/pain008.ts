// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * pain.008 (SEPA Core direct debit initiation) builder: pure function, no
 * I/O. One PmtInf block per file. Amounts are summed as integer cents and
 * formatted with two decimals, never through floats.
 *
 * Format: pain.008.001.08 only (DK Anlage 3, GBIC_5, BICFI elements).
 * Texts are transliterated to the SEPA Latin set and cut to field length.
 */
import { MAX_ID, MAX_NAME, MAX_REMITTANCE, escapeXml, toSepaText } from './charset'
import { assertValidPain008, isNonEeaSepaIban, normaliseSepaIban } from './validate'
import type { Pain008Input, SepaAddress, SepaTransaction } from './types'

export const formatCents = (cents: number): string => {
  const whole = Math.floor(cents / 100)
  return `${whole}.${String(cents % 100).padStart(2, '0')}`
}

const el = (name: string, content: string, attrs = ''): string => `<${name}${attrs}>${content}</${name}>`
const text = (name: string, value: string, max: number): string => el(name, escapeXml(toSepaText(value, max)))

const finInstnId = (bic: string | null | undefined): string =>
  el(
    'FinInstnId',
    bic ? el('BICFI', bic.toUpperCase()) : el('Othr', el('Id', 'NOTPROVIDED'))
  )

const account = (iban: string): string => el('Id', el('IBAN', normaliseSepaIban(iban)!))

const nm = (value: string): string => el('Nm', escapeXml(toSepaText(value, MAX_NAME)))

/** PostalAddress24 in schema order; empty optional parts are left out */
const postalAddress = (a: SepaAddress): string => {
  const opt = (name: string, value: string | null | undefined, max: number): string =>
    value && toSepaText(value, max) ? text(name, value, max) : ''
  return el(
    'PstlAdr',
    opt('StrtNm', a.street, 70) +
      opt('BldgNb', a.buildingNumber, 16) +
      opt('PstCd', a.postCode, 16) +
      text('TwnNm', a.town, 35) +
      el('Ctry', a.country)
  )
}

const amendment = (tx: SepaTransaction): string => {
  const a = tx.amendment
  if (!a || (!a.originalIban && !a.originalDebtorAgentSmnda)) return ''
  const details =
    (a.originalIban ? el('OrgnlDbtrAcct', account(a.originalIban)) : '') +
    (a.originalDebtorAgentSmnda ? el('OrgnlDbtrAgt', el('FinInstnId', el('Othr', el('Id', 'SMNDA')))) : '')
  return el('AmdmntInd', 'true') + el('AmdmntInfDtls', details)
}

const transaction = (tx: SepaTransaction): string =>
  el(
    'DrctDbtTxInf',
    el('PmtId', el('EndToEndId', escapeXml(tx.endToEndId))) +
      el('InstdAmt', formatCents(tx.amountCents), ' Ccy="EUR"') +
      el(
        'DrctDbtTx',
        el(
          'MndtRltdInf',
          el('MndtId', escapeXml(tx.mandateId)) + el('DtOfSgntr', tx.mandateSignedOn) + amendment(tx)
        )
      ) +
      el('DbtrAgt', finInstnId(tx.debtor.bic)) +
      el(
        'Dbtr',
        nm(tx.debtor.name) +
          (tx.debtor.address && isNonEeaSepaIban(tx.debtor.iban) ? postalAddress(tx.debtor.address) : '')
      ) +
      el('DbtrAcct', account(tx.debtor.iban)) +
      (toSepaText(tx.remittance, MAX_REMITTANCE) ? el('RmtInf', text('Ustrd', tx.remittance, MAX_REMITTANCE)) : '')
  )

export const buildPain008 = (input: Pain008Input): string => {
  assertValidPain008(input)
  const sequenceType = input.sequenceType ?? 'RCUR'
  const count = input.transactions.length
  const sum = formatCents(input.transactions.reduce((total, tx) => total + tx.amountCents, 0))
  const namespace = 'urn:iso:std:iso:20022:tech:xsd:pain.008.001.08'
  const msgId = escapeXml(input.msgId)

  const groupHeader = el(
    'GrpHdr',
    el('MsgId', msgId) +
      el('CreDtTm', input.createdAt.toISOString().slice(0, 19)) +
      el('NbOfTxs', String(count)) +
      el('CtrlSum', sum) +
      el('InitgPty', nm(input.initiatingPartyName))
  )

  const paymentInfo = el(
    'PmtInf',
    // PmtInfId reuses the message id (35 chars max, same character rules)
    el('PmtInfId', msgId.slice(0, MAX_ID)) +
      el('PmtMtd', 'DD') +
      el('BtchBookg', 'true') +
      el('NbOfTxs', String(count)) +
      el('CtrlSum', sum) +
      el(
        'PmtTpInf',
        el('SvcLvl', el('Cd', 'SEPA')) +
          el('LclInstrm', el('Cd', input.localInstrument ?? 'CORE')) +
          el('SeqTp', sequenceType)
      ) +
      el('ReqdColltnDt', input.collectionDate) +
      el('Cdtr', nm(input.creditor.name) + (input.creditor.address ? postalAddress(input.creditor.address) : '')) +
      el('CdtrAcct', account(input.creditor.iban)) +
      el('CdtrAgt', finInstnId(input.creditor.bic)) +
      el('ChrgBr', 'SLEV') +
      el(
        'CdtrSchmeId',
        el(
          'Id',
          el(
            'PrvtId',
            el('Othr', el('Id', escapeXml(input.creditor.creditorId)) + el('SchmeNm', el('Prtry', 'SEPA')))
          )
        )
      ) +
      input.transactions.map((tx) => transaction(tx)).join('')
  )

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<Document xmlns="${namespace}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    el('CstmrDrctDbtInitn', groupHeader + paymentInfo) +
    '</Document>\n'
  )
}
