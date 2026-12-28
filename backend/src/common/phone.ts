// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Phone numbers of members: what the validator accepts, and the one place
 * that turns German-style input into that form.
 *
 * Used by the member schemas, the CSV import and the one-off cleanup of
 * stored numbers (`bun run db:normalise-phones`).
 */

/** A leading +, then digits with spaces, dashes and parentheses */
const PHONE_PATTERN = /^\+\d[\d\s\-()]+$/
const MIN_DIGITS = 8
/** E.164 allows at most 15 digits; more is two numbers run together */
const MAX_DIGITS = 15

export const PHONE_FORMAT_MESSAGE = 'Invalid phone format. Use international format like +49 or +44'

/** What the member and application schemas accept: `+`, then at least 8 digits */
export function isValidPhone(value: string): boolean {
  const phone = value.trim()
  return PHONE_PATTERN.test(phone) && phone.replace(/\D/g, '').length >= MIN_DIGITS
}

/**
 * How a number was written, as far as the normaliser could tell. The cleanup
 * script reports counts per pattern, never the numbers themselves.
 */
export type PhonePattern =
  /** nothing stored */
  | 'empty'
  /** accepted as it is, left alone */
  | 'valid'
  /** `+49 151/2345678`, `+49.89.123456`: a country code, but separators the validator refuses */
  | 'separators'
  /** `+49 (0)89 …`, `+44 (0)20 …`, `+49 0151 …`: the national 0 kept after the country code */
  | 'trunk-zero'
  /** `+49049 151 …`: the old import's version of `0049 151 …` */
  | 'import-mangled'
  /** `0049 151 …`, `0041 44 …` */
  | 'international-00'
  /** `0151 2345678`, `(089) 123456`, `0151/2345678` */
  | 'national-0'
  /** `151 2345678`: a German mobile number without its 0 */
  | 'mobile-without-0'
  /** `49 151 2345678`: a German mobile number with country code but no + */
  | 'country-code-without-plus'
  /** anything else - left as it is, the member form flags it */
  | 'unconvertible'

export type PhoneNormalisation = {
  /** the normalised number, or the input unchanged */
  value: string
  pattern: PhonePattern
  changed: boolean
}

const keep = (raw: string, pattern: PhonePattern): PhoneNormalisation => ({ value: raw, pattern, changed: false })

const digitCount = (value: string): number => value.replace(/\D/g, '').length
const acceptable = (candidate: string): boolean => isValidPhone(candidate) && digitCount(candidate) <= MAX_DIGITS

/** A German mobile number without its 0: 15x, 16x, 17x, 10 or 11 digits */
const MOBILE = '1[5-7]\\d{8,9}'
const MOBILE_ONLY = new RegExp(`^${MOBILE}$`)
const MOBILE_WITH_49 = new RegExp(`^49${MOBILE}$`)
const IMPORTED_0049_MOBILE = new RegExp(`^\\+49049(${MOBILE})$`)
const ZERO_MOBILE = new RegExp(`^\\+490(${MOBILE})$`)

/**
 * `+490…` is never a German number. It is either the national 0 written
 * after +49 (`+49 0151 …`), or what the old import made of `00<cc>…` - it
 * replaced the leading 0 with +49, so `0049 151 …` became `+49049 151 …` and
 * `0041 44 …` became `+49041 44 …`. The two readings only part reliably for
 * mobile numbers; anything else is `ambiguous`.
 */
function zeroAfter49(candidate: string): { value: string; pattern: 'trunk-zero' | 'import-mangled' } | 'ambiguous' | null {
  if (!candidate.startsWith('+490')) return null
  const imported = IMPORTED_0049_MOBILE.exec(candidate)
  if (imported) return { value: `+49${imported[1]}`, pattern: 'import-mangled' }
  const zero = ZERO_MOBILE.exec(candidate)
  if (zero) return { value: `+49${zero[1]}`, pattern: 'trunk-zero' }
  return 'ambiguous'
}

/**
 * Turn a phone number into `+<digits>` where that is unambiguous, otherwise
 * return it unchanged.
 *
 * - accepted values stay as they are written, except `(0)` after the country
 *   code and `+49 0` / `+49049` in front of a mobile number
 * - spaces, `/`, `-`, `.` and parentheses go; `(0)` after a country code goes too
 * - `00<cc>…` becomes `+<cc>…`, a leading single `0` becomes `+49`
 * - without a leading 0 only German mobile numbers (`15x`, `16x`, `17x`, 10 or
 *   11 digits) are taken as German; `89 1234567` could be a Munich number or a
 *   local one without area code, and stays
 * - letters, other characters, fewer than 8 or more than 15 digits, or
 *   `+490…` that isn't a mobile number: unchanged
 */
export function normalisePhone(raw: string): PhoneNormalisation {
  const input = raw.trim()
  if (!input) {
    return keep(raw, 'empty')
  }

  if (isValidPhone(input)) {
    const withoutTrunk = input.includes('(0)') ? input.replace(/\(0\)/g, '') : input
    let candidate = `+${withoutTrunk.replace(/\D/g, '')}`
    let pattern: PhonePattern | null = withoutTrunk !== input ? 'trunk-zero' : null
    const zero = zeroAfter49(candidate)
    if (zero && zero !== 'ambiguous') {
      candidate = zero.value
      pattern = zero.pattern
    }
    if (pattern && acceptable(candidate)) {
      return { value: candidate, pattern, changed: true }
    }
    return keep(raw, 'valid')
  }

  let compact = input.replace(/[\s/.\-]/g, '')
  // "(0)" is the national 0: dropped after a country code, kept without one
  compact = /^(\+|00)/.test(compact) ? compact.replace(/\(0\)/g, '') : compact.replace(/\(0\)/g, '0')
  compact = compact.replace(/[()]/g, '')
  if (!/^\+?\d+$/.test(compact)) {
    return keep(raw, 'unconvertible')
  }

  let candidate: string
  let pattern: PhonePattern
  if (compact.startsWith('+')) {
    candidate = compact
    pattern = 'separators'
  } else if (/^00[1-9]/.test(compact)) {
    candidate = `+${compact.slice(2)}`
    pattern = 'international-00'
  } else if (/^0[1-9]/.test(compact)) {
    candidate = `+49${compact.slice(1)}`
    pattern = 'national-0'
  } else if (MOBILE_ONLY.test(compact)) {
    candidate = `+49${compact}`
    pattern = 'mobile-without-0'
  } else if (MOBILE_WITH_49.test(compact)) {
    candidate = `+${compact}`
    pattern = 'country-code-without-plus'
  } else {
    return keep(raw, 'unconvertible')
  }

  const zero = zeroAfter49(candidate)
  if (zero === 'ambiguous') {
    // Written as 0049 0…, the 0 can only be the national one; after a +
    // it may be the old import's doing
    if (pattern !== 'international-00') {
      return keep(raw, 'unconvertible')
    }
    candidate = `+49${candidate.slice(4)}`
  } else if (zero) {
    candidate = zero.value
    if (pattern === 'separators') pattern = zero.pattern
  }

  if (!acceptable(candidate)) {
    return keep(raw, 'unconvertible')
  }
  return { value: candidate, pattern, changed: true }
}

/** The normalised number, or the input unchanged when that isn't safe */
export function normalisePhoneNumber(raw: string): string {
  return normalisePhone(raw).value
}
