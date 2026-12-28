// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The names of the public form end up in mails sent from the club's address,
 * and mail programs turn anything that looks like an address into a link. So
 * names must not look like one. Real names with dots, apostrophes, hyphens,
 * spaces and accents stay valid ("Dr. St. John O'Neill-Müller jr.").
 *
 * Same rule as backend/src/common/personName.ts; change both.
 */

// Endings mail programs link without "http://". Not "in": "Mag.a" and "Dr.in" are titles
const ENDINGS =
  'com|net|org|de|at|ch|eu|info|biz|io|co|me|ru|cn|su|xyz|top|shop|online|site|app|dev|link|click|live|club|store|' +
  'tk|ml|ga|cf|gq|ly|to|cc|tv|ws|us|uk|fr|nl|it|es|pl|be|dk|se|no|fi|cz|sk|hu|ro|bg|gr|pt|ie|jp|br|au|ca|pro|fun|icu|buzz|vip|work|support|zip|mov'

// No lookbehind in this file: Safari before 16.4 cannot load a script that has one
// "Dr.De Luca" and "Ma.de los Angeles" are a title and a name, not a domain
const TITLE = /(^|[^\p{L}\p{N}.-])(?:(?:dr|prof|mag|mons|ma|mr|mrs|ms|st|ste|jr|sr|dipl|ing|med)\.)+/giu

const ADDRESS = new RegExp(
  [
    '@',
    '://',
    String.raw`\bwww\.`,
    String.raw`\b(?:mailto|tel):`,
    String.raw`\d{1,3}(?:\.\d{1,3}){3}`,
    // "a.de" reads as initials, "x.com" does not
    String.raw`(?:^|[^\p{L}\p{N}-])(?:[\p{L}\p{N}-]{2,}\.(?:${ENDINGS})|[\p{L}\p{N}]\.(?:com|net|org))(?![\p{L}\p{N}-])`,
  ].join('|'),
  'iu'
)

/** Longer than any field that takes a name */
const MAX_CHECKED_LENGTH = 1000

/** Line breaks and other control characters would let a name shape the mail */
const CONTROL = /[\p{Cc}\u2028\u2029]/u

/**
 * False if the value looks like a web or mail address. `slashes` allows "/",
 * as in "c/o" or a joint account holder; a person's name has none.
 */
export function isPlainName(value: string, { slashes = false } = {}): boolean {
  // zod runs this even when max() has failed, and NFKC can grow the text
  if (value.length > MAX_CHECKED_LENGTH) return false
  // Full-width letters and dots, and invisible characters, must not hide one
  const text = value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\u3002/g, '.')
  if (CONTROL.test(text) || (!slashes && /[/\\]/.test(text))) return false
  return !ADDRESS.test(text.replace(TITLE, '$1 '))
}
