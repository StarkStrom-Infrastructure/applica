// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { buildPain008, formatCents } from '../pain008'
import { SepaValidationError } from '../types'
import { baseInput } from './fixture'

const golden = (name: string): Promise<string> => Bun.file(`${import.meta.dir}/golden/${name}`).text()

describe('buildPain008 golden files', () => {
  test('pain.008.001.08', async () => {
    const xml = buildPain008(baseInput())
    if (process.env['UPDATE_GOLDEN']) await Bun.write(`${import.meta.dir}/golden/pain008-08.xml`, xml)
    expect(xml).toBe(await golden('pain008-08.xml'))
  })
})

describe('buildPain008 content', () => {
  test('totals come from integer cents', () => {
    const input = baseInput()
    const cents = [1, 2, 3, 10, 29, 30, 99, 100, 101, 1999, 12345, 7]
    input.transactions = cents.map((amountCents, i) => ({
      ...input.transactions[0]!,
      endToEndId: `E2E-${i}`,
      amountCents,
    }))
    const xml = buildPain008(input)
    // 0.1 + 0.2 style float drift must not appear: exact sum is 14726 cents
    expect(xml.match(/<CtrlSum>147\.26<\/CtrlSum>/g)).toHaveLength(2)
    expect(xml.match(/<NbOfTxs>12<\/NbOfTxs>/g)).toHaveLength(2)
  })

  test('formatCents', () => {
    expect([0, 5, 100, 101, 123456789].map(formatCents)).toEqual(['0.00', '0.05', '1.00', '1.01', '1234567.89'])
  })

  test('RCUR is default, sequence type can be set', () => {
    expect(buildPain008(baseInput())).toContain('<SeqTp>RCUR</SeqTp>')
    expect(buildPain008({ ...baseInput(), sequenceType: 'FRST' })).toContain('<SeqTp>FRST</SeqTp>')
  })

  test('BICFI element, NOTPROVIDED without BIC', () => {
    const xml = buildPain008(baseInput())
    expect(xml).toContain('<BICFI>COBADEFFXXX</BICFI>')
    expect(xml).not.toContain('<BIC>')
    expect(xml).toContain('<FinInstnId><Othr><Id>NOTPROVIDED</Id></Othr></FinInstnId>')
  })

  test('amendment with IBAN and SMNDA', () => {
    const xml = buildPain008(baseInput())
    expect(xml).toContain(
      '<AmdmntInd>true</AmdmntInd><AmdmntInfDtls><OrgnlDbtrAcct><Id><IBAN>DE02500105170137075030</IBAN></Id></OrgnlDbtrAcct>' +
        '<OrgnlDbtrAgt><FinInstnId><Othr><Id>SMNDA</Id></Othr></FinInstnId></OrgnlDbtrAgt></AmdmntInfDtls>'
    )
    expect(xml.match(/AmdmntInd/g)).toHaveLength(2)
  })

  test('transliterates and escapes', () => {
    const input = baseInput()
    input.transactions[0]!.debtor.name = "Jörg Müller-Ößmann & Söhne <O'Neil> \"x\""
    input.transactions[0]!.remittance = 'Beitrag für Zoë – Ärger'
    const xml = buildPain008(input)
    expect(xml).toContain('<Nm>Joerg Mueller-Oessmann Soehne O&apos;Neil x</Nm>')
    expect(xml).toContain('<Ustrd>Beitrag fuer Zoe Aerger</Ustrd>')
    expect(xml).not.toContain('&amp;')
    expect(/[^\x20-\x7e\n]/.test(xml)).toBe(false)
  })

  test('long names and remittance are cut', () => {
    const input = baseInput()
    input.transactions[0]!.debtor.name = 'N'.repeat(100)
    input.transactions[0]!.remittance = 'R'.repeat(200)
    const xml = buildPain008(input)
    expect(xml).toContain(`<Nm>${'N'.repeat(70)}</Nm>`)
    expect(xml).toContain(`<Ustrd>${'R'.repeat(140)}</Ustrd>`)
  })

  test('creation timestamp has no milliseconds', () => {
    expect(buildPain008(baseInput())).toContain('<CreDtTm>2027-01-04T09:30:15</CreDtTm>')
  })
})

describe('buildPain008 validation', () => {
  const problemsOf = (mutate: (i: ReturnType<typeof baseInput>) => void): string[] => {
    const input = baseInput()
    mutate(input)
    try {
      buildPain008(input)
    } catch (error) {
      expect(error).toBeInstanceOf(SepaValidationError)
      return (error as SepaValidationError).problems.map((p) => `${p.path}:${p.code}`)
    }
    return []
  }

  test('valid input has no problems', () => {
    expect(problemsOf(() => {})).toEqual([])
  })

  test('lists all problems by transaction index, without values', () => {
    const input = baseInput()
    input.transactions[0]!.debtor.iban = 'DE00000000000000000000'
    input.transactions[0]!.debtor.name = 'Geheimname Testperson'
    input.transactions[1]!.amountCents = 0
    input.transactions[1]!.debtor.bic = 'nope'
    input.collectionDate = '2027-01-17'
    let error: unknown
    try {
      buildPain008(input)
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(SepaValidationError)
    const e = error as SepaValidationError
    expect(e.problems.map((p) => `${p.path}:${p.code}`)).toEqual([
      'collectionDate:not_target_business_day',
      'transactions[0].debtor.iban:invalid_iban',
      'transactions[1].amountCents:invalid_amount',
      'transactions[1].debtor.bic:invalid_bic',
    ])
    expect(e.message).not.toContain('DE0000')
    expect(e.message).not.toContain('Geheimname')
  })

  test('rejects bad inputs', () => {
    expect(problemsOf((i) => (i.creditor.creditorId = 'DE99ZZZ09999999999'))).toEqual(['creditor.creditorId:invalid_creditor_id'])
    expect(problemsOf((i) => (i.creditor.iban = 'US64SVBKUS6S3300958879'))).toEqual(['creditor.iban:invalid_iban'])
    expect(problemsOf((i) => (i.transactions[0]!.amountCents = 10.5))).toEqual(['transactions[0].amountCents:invalid_amount'])
    expect(problemsOf((i) => (i.transactions = []))).toEqual(['transactions:empty'])
    expect(problemsOf((i) => (i.transactions[0]!.mandateId = 'has space'))).toEqual(['transactions[0].mandateId:invalid_identifier'])
    expect(problemsOf((i) => (i.transactions[1]!.endToEndId = i.transactions[0]!.endToEndId))).toEqual(['transactions[1].endToEndId:duplicate'])
    expect(problemsOf((i) => (i.collectionDate = '2027-02-30'))).toEqual(['collectionDate:invalid_date'])
    expect(problemsOf((i) => (i.collectionDate = '2027-03-26'))).toEqual(['collectionDate:not_target_business_day'])
    expect(problemsOf((i) => (i.transactions[0]!.mandateSignedOn = '01.10.2024'))).toEqual(['transactions[0].mandateSignedOn:invalid_date'])
  })
})

type Node = { name: string; attrs: string; text: string; children: Node[] }

/** Minimal element parser for our own (attribute-light, no mixed content) output */
const parse = (xml: string): Node => {
  const root: Node = { name: '#root', attrs: '', text: '', children: [] }
  const stack = [root]
  const re = /<(\/?)([A-Za-z0-9:]+)([^>]*)>|([^<]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml.replace(/^<\?xml[^>]*\?>\s*/, '')))) {
    const top = stack[stack.length - 1]!
    if (m[4] !== undefined) top.text += m[4].trim()
    else if (m[1]) stack.pop()
    else {
      const node: Node = { name: m[2]!, attrs: m[3]!, text: '', children: [] }
      top.children.push(node)
      stack.push(node)
    }
  }
  return root.children[0]!
}

const names = (n: Node): string[] => n.children.map((c) => c.name)
const child = (n: Node, name: string): Node => {
  const c = n.children.find((x) => x.name === name)
  if (!c) throw new Error(`missing ${name} in ${n.name}`)
  return c
}
const path = (n: Node, ...p: string[]): Node => p.reduce(child, n)
const SEPA_TEXT = /^[a-zA-Z0-9/\-?:().,'+ ]+$/
const decode = (t: string): string => t.replace(/&apos;/g, "'").replace(/&amp;/g, '&')

describe('buildPain008 structure (pain.008.001.08 C2PSP, checked without the official XSD)', () => {
  const doc = parse(buildPain008(baseInput()))
  const pmtInf = path(doc, 'CstmrDrctDbtInitn', 'PmtInf')
  const txs = pmtInf.children.filter((c) => c.name === 'DrctDbtTxInf')

  test('namespace and element order', () => {
    expect(doc.attrs).toContain('xmlns="urn:iso:std:iso:20022:tech:xsd:pain.008.001.08"')
    expect(names(doc)).toEqual(['CstmrDrctDbtInitn'])
    expect(names(path(doc, 'CstmrDrctDbtInitn'))).toEqual(['GrpHdr', 'PmtInf'])
    expect(names(path(doc, 'CstmrDrctDbtInitn', 'GrpHdr'))).toEqual(['MsgId', 'CreDtTm', 'NbOfTxs', 'CtrlSum', 'InitgPty'])
    expect(names(pmtInf).filter((n) => n !== 'DrctDbtTxInf')).toEqual([
      'PmtInfId', 'PmtMtd', 'BtchBookg', 'NbOfTxs', 'CtrlSum', 'PmtTpInf', 'ReqdColltnDt',
      'Cdtr', 'CdtrAcct', 'CdtrAgt', 'ChrgBr', 'CdtrSchmeId',
    ])
    expect(names(pmtInf).slice(-txs.length)).toEqual(txs.map(() => 'DrctDbtTxInf'))
    for (const tx of txs) {
      expect(names(tx)).toEqual(['PmtId', 'InstdAmt', 'DrctDbtTx', 'DbtrAgt', 'Dbtr', 'DbtrAcct', 'RmtInf'])
      expect(names(path(tx, 'DrctDbtTx', 'MndtRltdInf')).slice(0, 2)).toEqual(['MndtId', 'DtOfSgntr'])
    }
    expect(names(path(txs[1]!, 'DrctDbtTx', 'MndtRltdInf'))).toEqual(['MndtId', 'DtOfSgntr', 'AmdmntInd', 'AmdmntInfDtls'])
  })

  test('constant values', () => {
    expect(path(pmtInf, 'PmtMtd').text).toBe('DD')
    expect(path(pmtInf, 'ChrgBr').text).toBe('SLEV')
    expect(path(pmtInf, 'PmtTpInf', 'SvcLvl', 'Cd').text).toBe('SEPA')
    expect(path(pmtInf, 'PmtTpInf', 'LclInstrm', 'Cd').text).toBe('CORE')
    expect(path(pmtInf, 'CdtrSchmeId', 'Id', 'PrvtId', 'Othr', 'SchmeNm', 'Prtry').text).toBe('SEPA')
    for (const tx of txs) expect(path(tx, 'InstdAmt').attrs).toBe(' Ccy="EUR"')
  })

  test('NbOfTxs and CtrlSum are consistent in header, PmtInf and transactions', () => {
    const header = path(doc, 'CstmrDrctDbtInitn', 'GrpHdr')
    const cents = txs.reduce((t, tx) => t + Math.round(Number(path(tx, 'InstdAmt').text) * 100), 0)
    for (const n of [header, pmtInf]) {
      expect(path(n, 'NbOfTxs').text).toBe(String(txs.length))
      expect(path(n, 'CtrlSum').text).toBe(formatCents(cents))
    }
    for (const tx of txs) expect(path(tx, 'InstdAmt').text).toMatch(/^\d+\.\d{2}$/)
  })

  test('all texts use the SEPA charset and respect field lengths', () => {
    const limits: Record<string, number> = { Nm: 70, Ustrd: 140, MsgId: 35, PmtInfId: 35, EndToEndId: 35, MndtId: 35 }
    const walk = (n: Node): void => {
      if (n.children.length === 0 && n.text) {
        const value = decode(n.text)
        if (limits[n.name]) expect(value.length).toBeLessThanOrEqual(limits[n.name]!)
        if (['Nm', 'Ustrd', 'MsgId', 'PmtInfId', 'EndToEndId', 'MndtId'].includes(n.name)) {
          expect(value).toMatch(SEPA_TEXT)
        }
        if (['MsgId', 'PmtInfId', 'EndToEndId', 'MndtId'].includes(n.name)) {
          expect(value).not.toMatch(/^\/|\/$|\/\/| /)
        }
      }
      n.children.forEach(walk)
    }
    walk(doc)
  })

  test('IBAN, BIC and date formats', () => {
    const ibans: string[] = []
    const walk = (n: Node): void => {
      if (n.name === 'IBAN') ibans.push(n.text)
      if (n.name === 'BICFI') expect(n.text).toMatch(/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/)
      if (['ReqdColltnDt', 'DtOfSgntr'].includes(n.name)) expect(n.text).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      n.children.forEach(walk)
    }
    walk(doc)
    expect(ibans.length).toBe(1 + txs.length + 1)
    for (const iban of ibans) expect(iban).toMatch(/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/)
  })
})
