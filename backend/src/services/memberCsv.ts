// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * CSV for the member import: reading (encoding, separator, quoted fields),
 * the column list with its German headers, and writing (template, error
 * report) in a form Excel opens and cannot turn into a formula.
 */

export const MAX_IMPORT_BYTES = 1024 * 1024
export const MAX_IMPORT_ROWS = 2000

export class CsvError extends Error {
  constructor(readonly code: 'empty' | 'too_many_rows' | 'unterminated_quote' | 'no_header' | 'unknown_columns' | 'missing_columns', message: string, readonly detail?: string[]) {
    super(message)
  }
}

/**
 * UTF-8 (with or without BOM) when the bytes are valid UTF-8, otherwise
 * Windows-1252, which is what Excel writes for "CSV" outside of "CSV UTF-8".
 */
export function decodeCsv(bytes: Uint8Array): string {
  let start = 0
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3
  const body = bytes.subarray(start)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    return new TextDecoder('windows-1252').decode(body)
  }
}

/** `;` or `,`: whichever occurs more often in the header line outside quotes (`;` on a tie, the German Excel default) */
export function detectDelimiter(text: string): ';' | ',' {
  let semicolons = 0
  let commas = 0
  let quoted = false
  for (const ch of text) {
    if (ch === '"') quoted = !quoted
    else if (!quoted && (ch === '\n' || ch === '\r')) break
    else if (!quoted && ch === ';') semicolons++
    else if (!quoted && ch === ',') commas++
  }
  return commas > semicolons ? ',' : ';'
}

/** RFC 4180: quoted fields may hold the delimiter, line breaks and `""`; CRLF and LF; blank lines are dropped */
export function parseCsv(text: string, delimiter: ';' | ',' = detectDelimiter(text)): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const endRow = (): void => {
    row.push(field)
    field = ''
    if (row.some((cell) => cell.trim() !== '')) rows.push(row)
    row = []
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += ch
    } else if (ch === '"' && field === '') quoted = true
    else if (ch === '"') field += ch
    else if (ch === delimiter) {
      row.push(field)
      field = ''
    } else if (ch === '\n') endRow()
    else if (ch === '\r') {
      if (text[i + 1] === '\n') i++
      endRow()
    } else field += ch
  }
  if (quoted) throw new CsvError('unterminated_quote', 'A quoted field is never closed')
  if (field !== '' || row.length > 0) endRow()
  return rows
}

export type ColumnKey =
  | 'membershipNumber' | 'firstName' | 'lastName' | 'birthDate' | 'faculty' | 'studentId'
  | 'street' | 'houseNumber' | 'postalCode' | 'city' | 'country' | 'phoneLandline' | 'phoneMobile'
  | 'emailUniversity' | 'emailPrivate' | 'membershipType' | 'isHonoraryMember'
  | 'membershipStartDate' | 'membershipEndDate' | 'paymentMethod' | 'sepaMandateSignedOn'
  | 'applicationSignaturePlace' | 'applicationSignatureDate' | 'accountHolder' | 'iban' | 'bic' | 'notes'

export type Column = { key: ColumnKey; header: string; required?: boolean; example: string }

/**
 * Headers are the German field labels of the member form (frontend
 * members.fields.*, checked by a test), in the order of the form.
 */
export const COLUMNS: readonly Column[] = [
  { key: 'membershipNumber', header: 'Mitgliedsnummer', example: '' },
  { key: 'firstName', header: 'Vorname', required: true, example: 'Erika' },
  { key: 'lastName', header: 'Nachname', required: true, example: 'Beispiel' },
  { key: 'birthDate', header: 'Geburtsdatum', example: '01.01.2000' },
  { key: 'faculty', header: 'Fakultät', example: 'Informatik' },
  { key: 'studentId', header: 'Matrikelnummer', example: '1234567' },
  { key: 'street', header: 'Straße', example: 'Musterweg' },
  { key: 'houseNumber', header: 'Hausnummer', example: '1' },
  { key: 'postalCode', header: 'Postleitzahl', example: '12345' },
  { key: 'city', header: 'Stadt', example: 'Musterstadt' },
  { key: 'country', header: 'Land', example: 'DE' },
  { key: 'phoneLandline', header: 'Festnetz', example: '' },
  { key: 'phoneMobile', header: 'Mobil', example: '0151 0000000' },
  { key: 'emailUniversity', header: 'Hochschul-E-Mail', example: '' },
  { key: 'emailPrivate', header: 'Private E-Mail', example: 'erika.beispiel@example.invalid' },
  { key: 'membershipType', header: 'Typ', example: 'regular' },
  { key: 'isHonoraryMember', header: 'Ehrenmitglied', example: 'nein' },
  { key: 'membershipStartDate', header: 'Startdatum', required: true, example: '01.04.2024' },
  { key: 'membershipEndDate', header: 'Enddatum', example: '' },
  { key: 'paymentMethod', header: 'Zahlungsweise', example: 'transfer' },
  { key: 'sepaMandateSignedOn', header: 'SEPA-Mandat unterschrieben am', example: '' },
  { key: 'applicationSignaturePlace', header: 'Unterschriftsort', example: 'Musterstadt' },
  { key: 'applicationSignatureDate', header: 'Unterschriftsdatum', example: '01.04.2024' },
  { key: 'accountHolder', header: 'Kontoinhaber', example: '' },
  { key: 'iban', header: 'IBAN', example: '' },
  { key: 'bic', header: 'BIC', example: '' },
  { key: 'notes', header: 'Notizen', example: 'Beispielzeile, vor dem Import löschen' },
]

/** Case, accents and punctuation do not matter: "Hochschul E-Mail", "hochschulemail" and "emailUniversity" all match */
function normaliseHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]/g, '')
}

const HEADER_INDEX = new Map<string, ColumnKey>(
  COLUMNS.flatMap((c) => [
    [normaliseHeader(c.header), c.key] as const,
    // The column names of the former import (and of the CSV export) keep working
    [normaliseHeader(c.key), c.key] as const,
  ])
)

export type ParsedCsv = {
  /** CSV header text per mapped column, for messages */
  headers: Map<ColumnKey, string>
  /** 1-based line number of the file (the header is line 1) and the cells by column */
  rows: Array<{ line: number; cells: Partial<Record<ColumnKey, string>> }>
}

/** Maps the header line to columns and the lines below to cells; unknown columns are refused, not ignored */
export function readMemberCsv(bytes: Uint8Array): ParsedCsv {
  if (bytes.length === 0) throw new CsvError('empty', 'The file is empty')
  const lines = parseCsv(decodeCsv(bytes))
  const [head, ...body] = lines
  if (!head) throw new CsvError('no_header', 'The file has no header line')

  const columnAt: Array<ColumnKey | null> = []
  const unknown: string[] = []
  const headers = new Map<ColumnKey, string>()
  for (const raw of head) {
    const key = HEADER_INDEX.get(normaliseHeader(raw)) ?? null
    if (!key && raw.trim()) unknown.push(raw.trim().slice(0, 60))
    if (key && headers.has(key)) throw new CsvError('unknown_columns', 'A column appears twice', [raw.trim().slice(0, 60)])
    if (key) headers.set(key, raw.trim())
    columnAt.push(key)
  }
  if (unknown.length) throw new CsvError('unknown_columns', 'Unknown columns', unknown)
  const missing = COLUMNS.filter((c) => c.required && !headers.has(c.key)).map((c) => c.header)
  if (missing.length) throw new CsvError('missing_columns', 'Required columns are missing', missing)
  if (body.length > MAX_IMPORT_ROWS) throw new CsvError('too_many_rows', `At most ${MAX_IMPORT_ROWS} rows per import`)

  // Row numbers are the record numbers of the file without blank lines (the header is 1), as a spreadsheet shows them
  const rows = body.map((cells, i) => {
    const out: Partial<Record<ColumnKey, string>> = {}
    columnAt.forEach((key, col) => {
      if (key) out[key] = (cells[col] ?? '').trim()
    })
    return { line: i + 2, cells: out }
  })
  return { headers, rows }
}

/**
 * Spreadsheet programs run a cell that starts with = + - @ (or a tab / CR)
 * as a formula: such a cell is written with a leading single quote. So is a
 * part behind a separator, for a program that splits at another one.
 */
export function formulaSafe(value: string): string {
  return value.replace(/(^|[;,\t\r\n])(?=[=+\-@])|^(?=[\t\r])/g, "$1'")
}

/** One CSV cell: formula-safe, quoted when it holds the delimiter, a quote or a line break */
export function csvCell(value: unknown): string {
  const text = formulaSafe(value === null || value === undefined ? '' : String(value))
  return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** UTF-8 with BOM (Excel then reads umlauts right), `;` separated, CRLF */
export function toCsv(rows: unknown[][]): string {
  return '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n'
}

export function templateCsv(): string {
  return toCsv([COLUMNS.map((c) => c.header), COLUMNS.map((c) => c.example)])
}
