// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { collectionDateProblem, exportRecheck, planRun, type MemberForRun, type RunContext } from '../runPlan'
import { addDays } from '../targetCalendar'

describe('collectionDateProblem (14 days, TARGET business day)', () => {
  const today = '2027-03-01'
  test('earliest date is today + 14 days, if it is a business day', () => {
    expect(collectionDateProblem('2027-03-15', today, 14)).toBeNull()
    expect(collectionDateProblem('2027-03-12', today, 14)).toBe('too_early')
    expect(collectionDateProblem('2027-03-01', today, 14)).toBe('too_early')
  })
  test('weekends and TARGET holidays are refused', () => {
    expect(collectionDateProblem('2027-03-20', today, 14)).toBe('not_target_business_day') // Saturday
    expect(collectionDateProblem('2027-03-21', today, 14)).toBe('not_target_business_day') // Sunday
    expect(collectionDateProblem('2027-03-26', today, 14)).toBe('not_target_business_day') // Good Friday
    expect(collectionDateProblem('2027-03-29', today, 14)).toBe('not_target_business_day') // Easter Monday
    expect(collectionDateProblem('2027-03-30', today, 14)).toBeNull()
    expect(collectionDateProblem('2027-05-03', '2027-04-01', 14)).toBeNull()
    expect(collectionDateProblem('2026-05-01', '2026-04-01', 14)).toBe('not_target_business_day')
    expect(collectionDateProblem('2026-12-25', '2026-11-01', 14)).toBe('not_target_business_day')
    expect(collectionDateProblem('2026-12-28', '2026-11-01', 14)).toBeNull()
    expect(collectionDateProblem('2027-01-01', '2026-11-01', 14)).toBe('not_target_business_day')
  })
  test('garbage and impossible dates', () => {
    expect(collectionDateProblem('2027-02-30', today, 14)).toBe('invalid')
    expect(collectionDateProblem('tomorrow', today, 14)).toBe('invalid')
  })
  test('addDays crosses month and year ends', () => {
    expect(addDays('2026-12-25', 14)).toBe('2027-01-08')
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28')
  })
})

const member = (id: number, over: Partial<MemberForRun> = {}): MemberForRun => ({
  id,
  membershipNumber: String(1000 + id),
  firstName: `Vorname${id}`,
  lastName: `Name${id}`,
  accountHolder: null,
  iban: 'DE89370400440532013000',
  bic: null,
  email: `m${id}@example.org`,
  country: 'DE',
  street: 'Str.',
  houseNumber: '1',
  postalCode: '80331',
  city: 'München',
  paymentMethod: 'direct_debit',
  payment: true,
  sepaMandateSignedOn: '2024-01-15',
  membershipEndDate: null,
  ...over,
})

const ctx: RunContext = {
  today: '2027-03-01',
  collectionDate: '2027-03-30',
  amountCents: 1500,
  remittance: 'Beitrag',
  mandatePrefix: 'CLUB',
  creditor: { name: 'Club e.V.', iban: 'DE02120300000000202051', bic: null, creditorId: 'DE98ZZZ09999999999' },
  endToEndId: (m) => `E${m.id}`,
}

describe('planRun', () => {
  test('eligible members become transactions with their mandate reference', () => {
    const { candidates, excluded, global } = planRun([member(1), member(2)], ctx)
    expect(global).toEqual([])
    expect(excluded).toEqual([])
    expect(candidates.map((c) => c.mandateRef)).toEqual(['CLUB1001', 'CLUB1002'])
    expect(candidates[0]?.transaction).toMatchObject({ amountCents: 1500, mandateSignedOn: '2024-01-15', endToEndId: 'E1' })
  })

  test('transfer payers, opt-outs and ended memberships are not part of the run and not listed', () => {
    const plan = planRun(
      [member(1, { paymentMethod: 'transfer' }), member(2, { payment: false }), member(3, { membershipEndDate: '2027-02-01' }), member(4)],
      ctx
    )
    expect(plan.candidates.map((c) => c.member.id)).toEqual([4])
    expect(plan.excluded).toEqual([])
  })

  test('a membership ending after the collection date is still debited, one ending before it is not', () => {
    expect(planRun([member(1, { membershipEndDate: '2027-06-30' })], ctx).candidates).toHaveLength(1)
    // Still a member today, gone when the money would be taken: no notice either
    expect(planRun([member(1, { membershipEndDate: '2027-03-15' })], ctx).candidates).toHaveLength(0)
  })

  test('problems are reported per member id, with the reasons', () => {
    const { candidates, excluded } = planRun(
      [
        member(1),
        member(2, { sepaMandateSignedOn: null }),
        member(3, { iban: null }),
        member(4, { iban: 'DE00123456780000000000' }),
        member(5, { email: null }),
        member(6, { membershipNumber: null }),
        member(7, { bic: 'nonsense' }),
        member(8, { iban: 'CH9300762011623852957', bic: null, city: null }),
      ],
      ctx
    )
    expect(candidates.map((c) => c.member.id)).toEqual([1])
    const byId = Object.fromEntries(excluded.map((e) => [e.memberId, e.reasons]))
    expect(byId[2]).toEqual(['no_mandate_date'])
    expect(byId[3]).toEqual(['no_iban'])
    expect(byId[4]).toEqual(['invalid_iban'])
    expect(byId[5]).toEqual(['no_email'])
    expect(byId[6]).toEqual(['no_membership_number'])
    expect(byId[7]).toEqual(['invalid_bic'])
    expect(byId[8]).toEqual(['missing_bic_or_address'])
  })

  test('a mandate reference with forbidden characters is excluded, not rewritten', () => {
    const { excluded } = planRun([member(1, { membershipNumber: 'A_1' })], ctx)
    expect(excluded).toEqual([{ memberId: 1, reasons: ['invalid_mandate_reference'] }])
  })

  test('creditor and date problems block the run instead of excluding members', () => {
    const bad = planRun([member(1)], { ...ctx, creditor: { ...ctx.creditor, creditorId: 'DE00ZZZ1' } })
    expect(bad.global).toContain('creditor.creditorId:invalid_creditor_id')
    expect(bad.excluded).toEqual([])
  })
})

describe('a return flag made from a spaced IBAN', () => {
  const spaced = 'DE89 3704 0044 0532 0130 00'
  const print = (iban: string, asStored?: boolean): string => (asStored ? `raw:${iban}` : `norm:${iban.replace(/ /g, '')}`)
  const flagged = member(1, { iban: spaced, invalidIbanFingerprint: `raw:${spaced}` })

  test('still keeps the member out of a run and out of the export', () => {
    expect(planRun([flagged], { ...ctx, fingerprintOf: print }).excluded).toEqual([{ memberId: 1, reasons: ['iban_invalid'] }])
    const item = { ibanFingerprint: print(spaced) }
    expect(exportRecheck({ ...flagged, minimisedAt: null }, item, '2027-03-30', print)).toBe('iban_invalid')
  })
})

describe('exportRecheck', () => {
  const item = { ibanFingerprint: 'fp', mandateSignedOn: '2024-01-15' }
  const check = (over: Partial<MemberForRun>) => exportRecheck({ ...member(1), minimisedAt: null, ...over }, item, '2027-03-30', () => 'fp')

  test('the mandate must still be the one the item was frozen with', () => {
    expect(check({})).toBeNull()
    expect(check({ sepaMandateSignedOn: '2027-03-02' })).toBe('mandate_invalid')
    expect(check({ sepaMandateSignedOn: null })).toBe('mandate_invalid')
  })
})
