// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import {
  isValidMemberEmail,
  isValidMemberPhone,
  mapServerValidationErrors,
  validateMemberForm,
  mandateDateErrorKey,
  type MemberFormValues,
} from '../memberValidation'

// The checksum itself is ngx-iban-validator's business; here only whether
// its answer reaches the field
const ibanErrorKey = (iban: string): string | null =>
  /^DE\d{20}$/.test(iban.replace(/\s/g, '')) ? null : 'validation.iban.invalid'

/** A member as an old CSV import left it: no signature date or place, no bank details */
function importedMember(overrides: MemberFormValues = {}): MemberFormValues {
  return {
    membershipNumber: '1042',
    firstName: 'Erika',
    lastName: 'Musterfrau',
    birthDate: null,
    phoneMobile: '+49 151 1234567',
    phoneLandline: '',
    emailPrivate: 'erika@example.com',
    emailUniversity: '',
    membershipType: 'regular',
    membershipStartDate: '2019-10-01',
    membershipEndDate: null,
    applicationSignaturePlace: '',
    applicationSignatureDate: null,
    accountHolder: '',
    iban: '',
    bic: '',
    ...overrides,
  }
}

function newMember(overrides: MemberFormValues = {}): MemberFormValues {
  return {
    membershipNumber: '1043',
    firstName: 'Max',
    lastName: 'Mustermann',
    birthDate: '2000-01-01',
    faculty: 'Informatik',
    studentId: '123456',
    street: 'Musterweg',
    houseNumber: '1',
    postalCode: '12345',
    city: 'Musterstadt',
    phoneMobile: '+49 151 7654321',
    phoneLandline: '',
    emailUniversity: 'max@hs.example.org',
    emailPrivate: '',
    membershipType: 'regular',
    membershipStartDate: '2026-10-01',
    applicationSignaturePlace: 'Musterstadt',
    applicationSignatureDate: '2026-09-15',
    paymentMethod: 'direct_debit',
    accountHolder: 'Max Mustermann',
    iban: 'DE89370400440532013000',
    bic: 'COBADEFFXXX',
    courseId: 1,
    degree: 'Bachelor',
    fields: [1],
    ...overrides,
  }
}

const edit = (form: MemberFormValues, removeBankDetails = false): ReturnType<typeof validateMemberForm> =>
  validateMemberForm(form, { mode: 'edit', removeBankDetails, ibanErrorKey })
const create = (form: MemberFormValues): ReturnType<typeof validateMemberForm> =>
  validateMemberForm(form, { mode: 'create', ibanErrorKey })
const fieldsOf = (issues: ReturnType<typeof validateMemberForm>): string[] => issues.map((issue) => issue.field)

describe('editing a member', () => {
  test('a new IBAN needs nothing the old record never had', () => {
    expect(edit(importedMember({ iban: 'DE89 3704 0044 0532 0130 00' }))).toEqual([])
  })

  test('an empty IBAN field keeps the stored one and is not an error', () => {
    expect(edit(importedMember({ iban: '' }))).toEqual([])
  })

  test('the masked IBAN is named as such, not as an invalid one', () => {
    expect(edit(importedMember({ iban: 'DE89 **** 3000' }))).toEqual([
      { field: 'iban', key: 'members.form.errors.maskedIban' },
    ])
  })

  test('switching to transfer ignores whatever is in the IBAN field', () => {
    expect(edit(importedMember({ paymentMethod: 'transfer', iban: 'DE00 kaputt' }))).toEqual([])
  })

  test('removing the bank details ignores whatever is in the IBAN field', () => {
    expect(edit(importedMember({ iban: 'DE89 **** 3000' }), true)).toEqual([])
  })

  // A phone number stored without the country code
  test('a phone number without country code is flagged at its field', () => {
    expect(edit(importedMember({ phoneMobile: '0151 1234567', iban: 'DE89370400440532013000' }))).toEqual([
      { field: 'phoneMobile', key: 'members.form.errors.invalidPhoneFormat' },
    ])
  })

  test('reports every problem, top to bottom', () => {
    const issues = edit(importedMember({
      firstName: ' ',
      phoneMobile: '0151 1234567',
      emailPrivate: 'erika(at)example.com',
      iban: 'DE00',
    }))
    expect(fieldsOf(issues)).toEqual(['firstName', 'phoneMobile', 'emailPrivate', 'iban'])
    expect(issues[0]!.key).toBe('validation.required')
  })

  test('the start date stays required - the database has no room for a member without one', () => {
    expect(fieldsOf(edit(importedMember({ membershipStartDate: '' })))).toEqual(['membershipStartDate'])
  })

  test('student fields are never required when editing', () => {
    expect(edit(importedMember({ faculty: '', studentId: '', emailUniversity: '' }))).toEqual([])
  })
})

describe('creating a member', () => {
  test('a complete student passes', () => {
    expect(create(newMember())).toEqual([])
  })

  test('names every missing field, including the ones that used to only grey out the button', () => {
    const issues = create(newMember({ applicationSignatureDate: null, fields: [], bic: '' }))
    expect(fieldsOf(issues)).toEqual(['applicationSignatureDate', 'bic', 'fields'])
  })

  test('one phone and one email are enough', () => {
    expect(fieldsOf(create(newMember({ phoneMobile: '', phoneLandline: '' })))).toEqual(['phoneMobile'])
    expect(create(newMember({ phoneMobile: '', phoneLandline: '+49 89 1234567' }))).toEqual([])
  })

  test('supporting members need no student data', () => {
    const supporting = newMember({
      membershipType: 'supporting',
      faculty: '',
      studentId: '',
      courseId: null,
      degree: '',
      fields: [],
      emailUniversity: '',
      emailPrivate: 'prof@example.com',
    })
    expect(create(supporting)).toEqual([])
  })

  test('direct debit still needs account holder, IBAN and BIC', () => {
    const issues = create(newMember({ accountHolder: '', iban: '', bic: '' }))
    expect(fieldsOf(issues)).toEqual(['accountHolder', 'iban', 'bic'])
  })

  test('a field leader does not need, and is not checked on, bank details', () => {
    const form = newMember({ accountHolder: '', iban: '', bic: '' })
    expect(validateMemberForm(form, { mode: 'create', bankDetails: false, ibanErrorKey })).toEqual([])
    expect(validateMemberForm(newMember({ iban: 'garbage' }), { mode: 'create', bankDetails: false, ibanErrorKey })).toEqual([])
  })

  test('paying by transfer needs no bank details', () => {
    expect(create(newMember({ paymentMethod: 'transfer', accountHolder: '', iban: '', bic: '' }))).toEqual([])
  })

  test('paying by transfer ignores whatever is left in the IBAN field', () => {
    expect(create(newMember({ paymentMethod: 'transfer', iban: 'DE00 kaputt' }))).toEqual([])
  })

  test('the payment method itself is required', () => {
    expect(fieldsOf(create(newMember({ paymentMethod: '' })))).toEqual(['paymentMethod'])
  })

  test('the degree is limited like in the backend', () => {
    expect(create(newMember({ degree: 'x'.repeat(51) }))).toEqual([
      { field: 'degree', key: 'members.form.errors.tooLong', params: { max: '50' } },
    ])
  })
})

describe('the formats mirror the backend', () => {
  test('phone: a leading +, at least 8 digits', () => {
    expect(isValidMemberPhone('+49 151 1234567')).toBe(true)
    expect(isValidMemberPhone(' +44 20 1234 5678 ')).toBe(true)
    expect(isValidMemberPhone('+1 (555) 123-4567')).toBe(true)
    expect(isValidMemberPhone('0151 1234567')).toBe(false)
    expect(isValidMemberPhone('+49 123')).toBe(false)
  })

  test('email: what zod accepts', () => {
    expect(isValidMemberEmail('erika.musterfrau@example.com')).toBe(true)
    expect(isValidMemberEmail(' erika@example.com ')).toBe(true)
    // the old frontend check let these through, the backend refuses them
    expect(isValidMemberEmail('erika@exämple.de')).toBe(false)
    expect(isValidMemberEmail('erika@example.c')).toBe(false)
  })
})

describe('mapping the backend errors back onto the form', () => {
  test('the current answer: errors with dotted paths', () => {
    const data = {
      message: 'Validation error',
      errors: [
        { path: 'phoneMobile', message: 'Invalid phone format. Use international format like +49 or +44', code: 'custom' },
        { path: 'iban', message: 'IBAN must not contain *', code: 'custom' },
      ],
    }
    expect(mapServerValidationErrors(data, 'edit')).toEqual({
      issues: [
        { field: 'phoneMobile', key: 'members.form.errors.invalidPhoneFormat' },
        { field: 'iban', key: 'members.form.errors.maskedIban' },
      ],
      unmatched: [],
    })
  })

  test('the old answer: zod issues as JSON in error.message', () => {
    const data = {
      success: false,
      error: {
        name: 'ZodError',
        message: JSON.stringify([{ code: 'invalid_format', path: ['applicationSignatureDate'], message: 'Invalid date format (YYYY-MM-DD)' }]),
      },
    }
    expect(mapServerValidationErrors(data, 'edit').issues).toEqual([
      { field: 'applicationSignatureDate', key: 'validation.invalidFormat' },
    ])
  })

  test('fields the form does not show are handed back for a notification', () => {
    const data = { errors: [{ path: 'emergencyContactPhone', message: 'Invalid phone format', code: 'custom' }] }
    expect(mapServerValidationErrors(data, 'edit')).toEqual({
      issues: [],
      unmatched: ['emergencyContactPhone: Invalid phone format'],
    })
  })

  test('a rule the form does not know keeps the backend wording', () => {
    const data = { errors: [{ path: 'city', message: 'Too long', code: 'too_big' }] }
    expect(mapServerValidationErrors(data, 'create').issues).toEqual([
      { field: 'city', key: 'members.form.errors.rejectedByServer', params: { message: 'Too long' } },
    ])
  })

  test('a body without validation errors maps to nothing', () => {
    expect(mapServerValidationErrors({ message: 'LDAP update failed: timeout' }, 'edit')).toEqual({ issues: [], unmatched: [] })
    expect(mapServerValidationErrors(undefined, 'edit')).toEqual({ issues: [], unmatched: [] })
  })
})

describe('the SEPA mandate date', () => {
  const edit = (overrides: MemberFormValues): ReturnType<typeof validateMemberForm> =>
    validateMemberForm(importedMember(overrides), { mode: 'edit', ibanErrorKey })

  test('a real day between 2009-11-02 and today is fine', () => {
    expect(mandateDateErrorKey('2009-11-02')).toBeNull()
    expect(mandateDateErrorKey('2024-02-29')).toBeNull()
    expect(edit({ sepaMandateSignedOn: '2024-05-01' })).toEqual([])
    expect(edit({ sepaMandateSignedOn: '' })).toEqual([])
  })

  test('before SEPA, in the future or not a day is flagged on its field', () => {
    const now = new Date('2026-11-13T12:00:00Z')
    expect(mandateDateErrorKey('2009-11-01', now)).toBe('members.form.errors.mandateDateTooOld')
    expect(mandateDateErrorKey('2026-11-20', now)).toBe('members.form.errors.mandateDateFuture')
    expect(mandateDateErrorKey('2026-02-31', now)).toBe('validation.invalidFormat')
    expect(edit({ sepaMandateSignedOn: '2001-01-01' })).toEqual([
      { field: 'sepaMandateSignedOn', key: 'members.form.errors.mandateDateTooOld' },
    ])
  })

  test('paying by transfer: not checked', () => {
    expect(edit({ paymentMethod: 'transfer', sepaMandateSignedOn: '2001-01-01' })).toEqual([])
  })

  test('the backend wording is mapped to the field', () => {
    const data = { errors: [{ path: ['sepaMandateSignedOn'], message: 'SEPA mandate date must not be in the future', code: 'custom' }] }
    expect(mapServerValidationErrors(data, 'edit').issues).toEqual([
      { field: 'sepaMandateSignedOn', key: 'members.form.errors.mandateDateFuture' },
    ])
  })
})

describe('the country', () => {
  const edit = (country: string): ReturnType<typeof validateMemberForm> =>
    validateMemberForm(importedMember({ country }), { mode: 'edit', ibanErrorKey })
  test('two capital letters or empty', () => {
    for (const ok of ['', 'DE', 'GB']) expect(edit(ok)).toEqual([])
    for (const bad of ['de', 'D', 'DEU', '1A']) {
      expect(edit(bad), bad).toEqual([{ field: 'country', key: 'members.form.errors.invalidCountry' }])
    }
  })
})
