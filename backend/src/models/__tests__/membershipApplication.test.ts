// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { InsertMembershipApplication } from '../membershipApplication'
import { syntheticPng } from '../../__tests__/fixtures'

/** A real image; sizes beyond the caps are only claimed in the header */
function pngDataUrl(width: number, height: number, magic = true): string {
  const fits = width <= 3000 && height <= 1500
  const png = syntheticPng(fits ? width : 1, fits ? height : 1)
  png.writeUInt32BE(width, 16)
  png.writeUInt32BE(height, 20)
  if (!magic) png[0] = 0
  return `data:image/png;base64,${png.toString('base64')}`
}

const valid = {
  firstName: 'Max',
  lastName: 'Mustermann',
  birthDate: '2000-01-01',
  faculty: 'Informatik',
  studentId: '12345678',
  street: 'Hauptstr.',
  houseNumber: '1',
  postalCode: '80333',
  city: 'München',
  phoneMobile: '+49 170 1234567',
  emailUniversity: 'max@uni.example.org',
  emailPrivate: 'Max.Mustermann@Example.ORG',
  emergencyContactName: 'Erika',
  emergencyContactPhone: '+49 170 7654321',
  accountHolder: 'Max Mustermann',
  iban: 'DE89 3704 0044 0532 0130 00',
  bic: 'COBADEFFXXX',
  signaturePng: pngDataUrl(600, 200),
  signedPlace: 'München',
  consentStatutes: true,
  consentSepa: true,
  consentNda: true,
  consentPrivacy: true,
}

describe('InsertMembershipApplication', () => {
  test('the publication consent is optional', () => {
    expect(InsertMembershipApplication.safeParse(valid).success).toBe(true)
    expect(InsertMembershipApplication.safeParse({ ...valid, consentPublication: true }).success).toBe(true)
    expect(InsertMembershipApplication.safeParse({ ...valid, consentPublication: false }).success).toBe(true)
  })

  test('the emergency contact is optional, but name and phone only as a pair', () => {
    const { emergencyContactName: _n, emergencyContactPhone: _p, ...without } = valid
    expect(InsertMembershipApplication.safeParse(without).success).toBe(true)
    expect(InsertMembershipApplication.safeParse({ ...valid, emergencyContactName: '', emergencyContactPhone: '' }).success).toBe(true)
    expect(InsertMembershipApplication.safeParse({ ...without, emergencyContactName: 'Erika' }).success).toBe(false)
    expect(InsertMembershipApplication.safeParse({ ...without, emergencyContactPhone: '+49 170 7654321' }).success).toBe(false)
    expect(InsertMembershipApplication.safeParse({ ...valid, emergencyContactPhone: 'abc' }).success).toBe(false)
  })

  test('IBAN: spaces and lower case are accepted and normalised', () => {
    for (const iban of ['DE89 3704 0044 0532 0130 00', 'de89370400440532013000', ' de89 3704 0044 0532 0130 00 ']) {
      const parsed = InsertMembershipApplication.safeParse({ ...valid, iban })
      expect(parsed.success).toBe(true)
      expect(parsed.data?.iban).toBe('DE89370400440532013000')
    }
  })

  test('IBAN: a wrong checksum or length is rejected with the Invalid IBAN message', () => {
    for (const iban of ['DE89370400440532013001', 'DE8937040044053201300', 'XX89370400440532013000', '']) {
      const parsed = InsertMembershipApplication.safeParse({ ...valid, iban })
      expect(parsed.success).toBe(false)
      expect(parsed.error?.issues.map((i) => i.message)).toContain('Invalid IBAN')
    }
  })

  test('IBAN: other SEPA countries are accepted', () => {
    for (const iban of ['NL91 ABNA 0417 1643 00', 'AT61 1904 3002 3457 3201', 'FR14 2004 1010 0505 0001 3M02 606']) {
      expect(InsertMembershipApplication.safeParse({ ...valid, iban }).success).toBe(true)
    }
  })

  test('the private email is normalised to lower case', () => {
    const parsed = InsertMembershipApplication.parse(valid)
    expect(parsed.emailPrivate).toBe('max.mustermann@example.org')
  })

  test('a normal signature is accepted', () => {
    expect(InsertMembershipApplication.safeParse(valid).success).toBe(true)
  })

  test('a signature with an oversized header is rejected', () => {
    const result = InsertMembershipApplication.safeParse({ ...valid, signaturePng: pngDataUrl(60_000, 60_000) })
    expect(result.success).toBe(false)
  })

  test('data that is not a PNG is rejected', () => {
    const result = InsertMembershipApplication.safeParse({ ...valid, signaturePng: pngDataUrl(600, 200, false) })
    expect(result.success).toBe(false)
  })
})

describe('names on the public form', () => {
  test.each(['firstName', 'lastName', 'accountHolder', 'emergencyContactName'])('%s must not look like an address', (field) => {
    const result = InsertMembershipApplication.safeParse({ ...valid, [field]: 'www.example.org' })
    expect(result.success).toBe(false)
    expect(result.error?.issues.map((i) => i.path.join('.'))).toEqual([field])
  })

  test('real names with punctuation and accents pass', () => {
    expect(InsertMembershipApplication.safeParse({ ...valid, firstName: 'Zoë-Marie J.', lastName: "St. John O'Neill" }).success).toBe(true)
  })
})
