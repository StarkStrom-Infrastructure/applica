import { describe, expect, test } from 'bun:test'
import { splitForSepa, describeMember, type SepaCandidate } from '../sepaExport'

const GOOD_IBAN = 'DE89370400440532013000'
const isValidIban = (iban: string): boolean => /^DE\d{20}$/.test(iban)

function member(overrides: Partial<SepaCandidate> = {}): SepaCandidate {
  return {
    membershipNumber: '1000',
    firstName: 'Anna',
    lastName: 'Beispiel',
    emailPrivate: 'anna@example.com',
    emailUniversity: null,
    membershipStartDate: '2020-01-01',
    membershipEndDate: null,
    payment: true,
    iban: GOOD_IBAN,
    bic: 'COBADEFFXXX',
    ...overrides,
  }
}

// The datepicker hands over local midnight
const CUTOFF = new Date(2026, 6, 1)
const split = (
  members: SepaCandidate[],
  terminatedUntil: Date | null = null
): ReturnType<typeof splitForSepa<SepaCandidate>> =>
  splitForSepa(members, { folgelastschriftCutoff: CUTOFF, terminatedUntil, isValidIban })

describe('first versus recurring debit', () => {
  // The bug behind #80: an unparsed date left the cutoff empty and put
  // everyone into the first-debit file
  test('a membership from before the cutoff is a recurring debit', () => {
    const result = split([member({ membershipStartDate: '2020-01-01' })])

    expect(result.folgelastschrift).toHaveLength(1)
    expect(result.erstlastschrift).toHaveLength(0)
  })

  test('a membership from after the cutoff is a first debit', () => {
    const result = split([member({ membershipStartDate: '2026-10-01' })])

    expect(result.erstlastschrift).toHaveLength(1)
    expect(result.folgelastschrift).toHaveLength(0)
  })

  test('the cutoff day itself counts as recurring', () => {
    expect(split([member({ membershipStartDate: '2026-07-01' })]).folgelastschrift).toHaveLength(1)
  })

  test('the two files together hold every debitable member, and none twice', () => {
    const members = [
      member({ membershipNumber: '1', membershipStartDate: '2019-05-01' }),
      member({ membershipNumber: '2', membershipStartDate: '2026-09-01' }),
      member({ membershipNumber: '3', membershipStartDate: '2021-01-01' }),
    ]
    const result = split(members)

    expect(result.erstlastschrift.length + result.folgelastschrift.length).toBe(3)
  })
})

describe('members left out', () => {
  test('an unusable IBAN is excluded and named', () => {
    const result = split([member({ iban: 'DE893704004405320125749', membershipNumber: '4711' })])

    expect(result.erstlastschrift).toHaveLength(0)
    expect(result.folgelastschrift).toHaveLength(0)
    expect(result.invalidIban).toEqual(['4711 Beispiel, Anna'])
  })

  test('a missing BIC, membership number or payment flag excludes as well', () => {
    const result = split([
      member({ bic: null }),
      member({ membershipNumber: null }),
      member({ payment: false }),
    ])

    expect(result.erstlastschrift).toHaveLength(0)
    expect(result.folgelastschrift).toHaveLength(0)
  })

  test('no email at all: debitable, but nobody could be told', () => {
    const result = split([member({ emailPrivate: null, emailUniversity: null })])

    expect(result.incomplete).toHaveLength(1)
    expect(result.folgelastschrift).toHaveLength(0)
  })

  test('the university address is enough', () => {
    const result = split([member({ emailPrivate: null, emailUniversity: 'anna@hs.example.org' })])

    expect(result.folgelastschrift).toHaveLength(1)
  })

  test('a member without an IBAN is not reported as having a broken one', () => {
    const result = split([member({ iban: null })])

    expect(result.invalidIban).toHaveLength(0)
  })

  test('paying by transfer: never debited, and named', () => {
    const result = split([
      member({ paymentMethod: 'transfer', iban: null, bic: null, membershipNumber: '4712' }),
      member({ paymentMethod: 'direct_debit' }),
    ])

    expect(result.folgelastschrift).toHaveLength(1)
    expect(result.erstlastschrift).toHaveLength(0)
    expect(result.byTransfer).toEqual(['4712 Beispiel, Anna'])
    expect(result.invalidIban).toHaveLength(0)
  })

  test('paying by transfer wins over bank details that are still stored', () => {
    const result = split([member({ paymentMethod: 'transfer', iban: 'broken', membershipNumber: '4713' })])

    expect(result.folgelastschrift).toHaveLength(0)
    expect(result.invalidIban).toHaveLength(0)
    expect(result.byTransfer).toEqual(['4713 Beispiel, Anna'])
  })

  test('no method at all (an older backend) counts as direct debit', () => {
    const result = split([member({ paymentMethod: undefined })])

    expect(result.folgelastschrift).toHaveLength(1)
    expect(result.byTransfer).toHaveLength(0)
  })
})

describe('members who have left', () => {
  test('without a cutoff, nobody who has left is debited', () => {
    const result = split([member({ membershipEndDate: '2026-08-31' })], null)

    expect(result.erstlastschrift).toHaveLength(0)
    expect(result.folgelastschrift).toHaveLength(0)
  })

  test('left after the cutoff: still debited', () => {
    const result = split([member({ membershipEndDate: '2026-08-31' })], new Date(2025, 6, 20))

    expect(result.folgelastschrift).toHaveLength(1)
  })

  test('left on the cutoff day: not debited again', () => {
    const result = split([member({ membershipEndDate: '2025-07-20' })], new Date(2025, 6, 20))

    expect(result.folgelastschrift).toHaveLength(0)
  })
})

describe('calendar days at the boundaries (local midnight from the datepicker)', () => {
  test('start the day before the cutoff is recurring, the day after is first', () => {
    expect(split([member({ membershipStartDate: '2026-06-30' })]).folgelastschrift).toHaveLength(1)
    expect(split([member({ membershipStartDate: '2026-07-01' })]).folgelastschrift).toHaveLength(1)
    expect(split([member({ membershipStartDate: '2026-07-02' })]).erstlastschrift).toHaveLength(1)
  })

  test('left the day before the cutoff day is not debited, the day after is', () => {
    const until = new Date(2025, 6, 20)
    expect(split([member({ membershipEndDate: '2025-07-19' })], until).folgelastschrift).toHaveLength(0)
    expect(split([member({ membershipEndDate: '2025-07-20' })], until).folgelastschrift).toHaveLength(0)
    expect(split([member({ membershipEndDate: '2025-07-21' })], until).folgelastschrift).toHaveLength(1)
  })
})

describe('describeMember', () => {
  test('reads as it does in the dialog', () => {
    expect(describeMember(member({ membershipNumber: '1000' }))).toBe('1000 Beispiel, Anna')
  })

  test('copes with a missing membership number', () => {
    expect(describeMember(member({ membershipNumber: null }))).toBe('? Beispiel, Anna')
  })
})

describe('hasEnded', () => {
  const today = new Date(2026, 10, 13)
  test('active until the end date has passed', async () => {
    const { hasEnded } = await import('../membershipDates')
    expect(hasEnded(null, today)).toBe(false)
    expect(hasEnded('2026-11-14', today)).toBe(false)
    expect(hasEnded('2026-11-13', today)).toBe(true)
    expect(hasEnded('2026-01-01', today)).toBe(true)
  })
})
