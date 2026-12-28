// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { buildPain008 } from '../pain008'
import { SepaValidationError } from '../types'
import { isNonEeaSepaIban, validatePain008 } from '../validate'
import { baseInput, nonEeaInput } from './fixture'

describe('SEPA countries outside the EEA', () => {
  test('classification', () => {
    expect(isNonEeaSepaIban('GB29NWBK60161331926819')).toBe(true)
    expect(isNonEeaSepaIban('CH9300762011623852957')).toBe(true)
    expect(isNonEeaSepaIban('FR1420041010050500013M02606')).toBe(false)
    expect(isNonEeaSepaIban('DE89370400440532013000')).toBe(false)
  })

  test('BIC, debtor address and creditor address are required', () => {
    const input = nonEeaInput()
    input.creditor.address = null
    input.transactions[0]!.debtor.bic = null
    input.transactions[0]!.debtor.address = null
    const codes = validatePain008(input).map((p) => `${p.path} ${p.code}`)
    expect(codes).toEqual([
      'creditor.address required_non_eea',
      'transactions[0].debtor.bic required_non_eea',
      'transactions[0].debtor.address required_non_eea',
    ])
    expect(() => buildPain008(input)).toThrow(SepaValidationError)
  })

  test('addresses need a town and a valid country', () => {
    const input = nonEeaInput()
    input.transactions[0]!.debtor.address = { town: ' ', country: 'gb' }
    const codes = validatePain008(input).map((p) => `${p.path} ${p.code}`)
    expect(codes).toEqual(['transactions[0].debtor.address.town empty_town', 'transactions[0].debtor.address.country invalid_country'])
  })

  test('writes structured addresses in schema order', () => {
    const xml = buildPain008(nonEeaInput())
    expect(xml).toContain(
      '<Dbtr><Nm>John Smith</Nm><PstlAdr><StrtNm>High Street</StrtNm><BldgNb>10</BldgNb><PstCd>SW1A 1AA</PstCd><TwnNm>London</TwnNm><Ctry>GB</Ctry></PstlAdr></Dbtr>'
    )
    expect(xml).toContain('<Cdtr><Nm>Beispielverein e.V.</Nm><PstlAdr><StrtNm>Musterstrasse</StrtNm>')
    expect(xml).toContain('<BICFI>NWBKGB2L</BICFI>')
  })

  test('an EEA debtor address is not written (data minimisation)', () => {
    const input = baseInput()
    input.transactions[0]!.debtor.address = { town: 'Paris', country: 'FR' }
    expect(buildPain008(input)).not.toContain('Paris')
  })
})
