// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { InsertMember, InsertMemberImport, UpdateMember, clearBankDetailsForTransfer } from '../member'

const newMember = {
  firstName: 'Erika',
  lastName: 'Mustermann',
  membershipStartDate: '2026-10-01',
}

describe('paymentMethod', () => {
  test('a new member pays by direct debit unless told otherwise', () => {
    const parsed = InsertMember.parse(newMember)
    expect(parsed.paymentMethod).toBe('direct_debit')
  })

  test('a new member paying by transfer needs no bank details', () => {
    const parsed = InsertMember.safeParse({ ...newMember, paymentMethod: 'transfer' })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.paymentMethod).toBe('transfer')
    expect(parsed.data?.iban).toBeUndefined()
  })

  test('the payment flag of the create form is no longer dropped', () => {
    expect(InsertMember.parse({ ...newMember, payment: false }).payment).toBe(false)
  })

  test('anything but the two methods is refused', () => {
    const parsed = InsertMember.safeParse({ ...newMember, paymentMethod: 'cash' })
    expect(parsed.success).toBe(false)
    expect(parsed.error?.issues[0]?.path).toEqual(['paymentMethod'])
  })

  test('an update may switch the method and leaves it alone otherwise', () => {
    expect(UpdateMember.parse({ paymentMethod: 'transfer' }).paymentMethod).toBe('transfer')
    expect(UpdateMember.parse({ notes: 'x' }).paymentMethod).toBeUndefined()
  })

  test('the CSV import defaults to direct debit, like the column did not exist', () => {
    expect(InsertMemberImport.parse(newMember).paymentMethod).toBe('direct_debit')
    expect(InsertMemberImport.parse({ ...newMember, paymentMethod: 'transfer' }).paymentMethod).toBe('transfer')
  })
})

describe('clearBankDetailsForTransfer', () => {
  const withBank: Record<string, string | null> = {
    firstName: 'Erika',
    accountHolder: 'Erika M.',
    iban: 'DE89370400440532013000',
    bic: 'COBADEFFXXX',
  }

  test('clears account holder, IBAN and BIC for transfer', () => {
    expect(clearBankDetailsForTransfer(withBank, 'transfer')).toEqual({
      firstName: 'Erika',
      accountHolder: null,
      iban: null,
      bic: null,
    })
  })

  test('leaves direct debit and an unknown method untouched', () => {
    expect(clearBankDetailsForTransfer(withBank, 'direct_debit')).toBe(withBank)
    expect(clearBankDetailsForTransfer(withBank, undefined)).toBe(withBank)
  })
})

describe('emergency contact and publication consent of a member', () => {
  const base = { firstName: 'A', lastName: 'B', membershipStartDate: '2026-01-01' }

  test('name and phone are optional, but only as a pair', () => {
    expect(InsertMember.safeParse(base).success).toBe(true)
    expect(InsertMember.safeParse({ ...base, emergencyContactName: 'E', emergencyContactPhone: '+49 170 7654321' }).success).toBe(true)
    expect(InsertMember.safeParse({ ...base, emergencyContactName: 'E', emergencyContactPhone: null }).success).toBe(false)
    expect(InsertMember.safeParse({ ...base, emergencyContactName: null, emergencyContactPhone: '+49 170 7654321' }).success).toBe(false)
  })

  test('an update judges the pair only when both are sent', () => {
    expect(UpdateMember.safeParse({ emergencyContactName: 'E' }).success).toBe(true)
    expect(UpdateMember.safeParse({ emergencyContactName: null, emergencyContactPhone: null }).success).toBe(true)
    expect(UpdateMember.safeParse({ emergencyContactName: 'E', emergencyContactPhone: null }).success).toBe(false)
  })

  test('the board can withdraw the publication consent, not grant it', () => {
    expect(UpdateMember.safeParse({ publicationConsentAt: null }).success).toBe(true)
    expect(UpdateMember.safeParse({ publicationConsentAt: '2026-01-01T00:00:00Z' }).success).toBe(false)
  })
})
