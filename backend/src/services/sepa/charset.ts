/**
 * SEPA Latin character set (EPC "SEPA Core Direct Debit" implementation
 * guidelines): a-z A-Z 0-9 / - ? : ( ) . , ' + and space. Everything else
 * has to be transliterated or replaced before it goes into a pain.008 file,
 * otherwise banks reject the whole file.
 */

export const MAX_NAME = 70
export const MAX_REMITTANCE = 140
export const MAX_ID = 35

/** German umlauts first (ae/oe/ue), then a few letters NFD cannot decompose */
const TRANSLITERATION: Record<string, string> = {
  ä: 'ae',
  ö: 'oe',
  ü: 'ue',
  Ä: 'Ae',
  Ö: 'Oe',
  Ü: 'Ue',
  ß: 'ss',
  ẞ: 'SS',
  æ: 'ae',
  Æ: 'AE',
  œ: 'oe',
  Œ: 'OE',
  ø: 'o',
  Ø: 'O',
  đ: 'd',
  Đ: 'D',
  ł: 'l',
  Ł: 'L',
  ð: 'd',
  Ð: 'D',
  þ: 'th',
  Þ: 'Th',
}

const DISALLOWED = /[^a-zA-Z0-9/\-?:().,'+ ]/g
const DISALLOWED_ID = /[^a-zA-Z0-9/\-?:().,'+]/g

const transliterate = (value: string): string => {
  const mapped = [...value.normalize('NFC')].map((c) => TRANSLITERATION[c] ?? c).join('')
  return mapped.normalize('NFD').replace(/[̀-ͯ]/g, '')
}

/** Cut to at most `max` characters (all characters are ASCII at this point) */
const truncate = (value: string, max: number): string => value.slice(0, max).trim()

/** Free text (names, remittance): transliterate, drop the rest, tidy, cut */
export const toSepaText = (value: string, maxLength: number): string =>
  truncate(transliterate(value).replace(DISALLOWED, ' ').replace(/\s+/g, ' ').trim(), maxLength)

/**
 * Identifier (MsgId, PmtInfId, EndToEndId, MndtId): like text but without
 * spaces, no leading or trailing "/" and no "//" (EPC rule for identifiers)
 */
export const toSepaIdentifier = (value: string, maxLength: number = MAX_ID): string => {
  const cleaned = transliterate(value)
    .trim()
    .replace(DISALLOWED_ID, '-')
    .replace(/\/{2,}/g, '/')
  return truncate(cleaned.replace(/^\/+/, ''), maxLength).replace(/\/+$/, '')
}

/** True if the value is already a valid identifier (no silent rewriting of mandate IDs) */
export const isValidSepaIdentifier = (value: string, maxLength: number = MAX_ID): boolean =>
  value.length > 0 &&
  value.length <= maxLength &&
  !/[^a-zA-Z0-9/\-?:().,'+]/.test(value) &&
  !value.startsWith('/') &&
  !value.endsWith('/') &&
  !value.includes('//')

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
}

/** Escape for XML text; call after transliteration (which already drops & < > ") */
export const escapeXml = (value: string): string => value.replace(/[&<>"']/g, (c) => XML_ESCAPES[c]!)
