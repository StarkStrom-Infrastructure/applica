// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { OWN_MEMBER_FIELDS, OwnPublicationConsent, UpdateOwnMember } from '../member'

describe('UpdateOwnMember (self-service allowlist)', () => {
  test('accepts every allowlisted field', () => {
    const r = UpdateOwnMember.safeParse({
      street: ' Weg ', houseNumber: '1', postalCode: '80333', city: 'Stadt', country: 'DE',
      phoneMobile: '+49 170 1234567', phoneLandline: null,
      emergencyContactName: 'Eva', emergencyContactPhone: '+49 89 123456',
    })
    expect(r.success).toBe(true)
    expect(Object.keys(r.data ?? {}).sort()).toEqual([...OWN_MEMBER_FIELDS].sort())
    expect(r.data?.street).toBe('Weg')
  })

  test.each(['emailPrivate', 'emailUniversity', 'firstName', 'lastName', 'membershipType', 'membershipEndDate', 'iban', 'bic', 'accountHolder', 'paymentMethod', 'ldapUid', 'notes', 'id', 'publicationConsentAt'])(
    'rejects %s',
    (key) => {
      expect(UpdateOwnMember.safeParse({ city: 'Ort', [key]: 'x' }).success).toBe(false)
    }
  )

  test('country must be an ISO alpha-2 code', () => {
    expect(UpdateOwnMember.safeParse({ country: 'AT' }).success).toBe(true)
    expect(UpdateOwnMember.safeParse({ country: 'Austria' }).success).toBe(false)
    expect(UpdateOwnMember.safeParse({ country: 'de' }).success).toBe(false)
  })

  test.each(['street', 'houseNumber', 'postalCode', 'city', 'emergencyContactName'])('%s rejects control characters', (key) => {
    for (const bad of ['a\nb', 'a\tb', 'a\u0000b', 'a\u202eb']) {
      expect(UpdateOwnMember.safeParse({ [key]: bad }).success).toBe(false)
    }
    expect(UpdateOwnMember.safeParse({ [key]: 'Müller-Straße 5' }).success).toBe(true)
  })

  test('rejects an empty change and too long values', () => {
    expect(UpdateOwnMember.safeParse({}).success).toBe(false)
    expect(UpdateOwnMember.safeParse({ city: 'x'.repeat(101) }).success).toBe(false)
  })

  test('emergency contact: name and phone together or neither', () => {
    expect(UpdateOwnMember.safeParse({ emergencyContactName: 'Eva', emergencyContactPhone: null }).success).toBe(false)
    expect(UpdateOwnMember.safeParse({ emergencyContactName: null, emergencyContactPhone: null }).success).toBe(true)
  })
})

describe('OwnPublicationConsent', () => {
  test('only a boolean "given"', () => {
    expect(OwnPublicationConsent.safeParse({ given: false }).success).toBe(true)
    expect(OwnPublicationConsent.safeParse({ given: 'true' }).success).toBe(false)
    expect(OwnPublicationConsent.safeParse({ given: true, at: 'x' }).success).toBe(false)
    expect(OwnPublicationConsent.safeParse({}).success).toBe(false)
  })
})
