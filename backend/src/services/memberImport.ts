// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * CSV member import in two steps: a dry run that validates and classifies
 * every row and writes nothing, and a commit that imports exactly the rows
 * the dry run said "create".
 *
 * The dry run keeps its result server-side under a random token (in memory,
 * 15 minutes, bound to the board member who ran it, usable once). The
 * browser only gets the token back, so what is imported cannot differ from
 * what was previewed. A restart of the backend drops pending tokens: the
 * user runs the dry run again. Single backend instance assumed.
 *
 * Imported members are database rows only. No LDAP account is created and no
 * mail is sent; the board creates accounts later (or the exact-mail linking
 * of the route links an account that already exists).
 */

import { isValidBIC, isValidIBAN, electronicFormatIBAN } from 'ibantools'
import { getTableColumns, sql } from 'drizzle-orm'
import { StatusCodes } from 'http-status-codes'
import { HTTPException } from 'hono/http-exception'
import { db } from '../db/db'
import { members } from '../db/schema'
import { InsertMember } from '../models/member'
import { normalisePhoneNumber } from '../common/phone'
import { generateToken, hashToken } from '../common/crypto'
import { logger } from '../common/logger'
import { useAuditLog } from './auditLog'
import { COLUMNS, CsvError, MAX_IMPORT_BYTES, readMemberCsv, toCsv, type ColumnKey } from './memberCsv'
import { isUniqueViolation } from '../db/errors'
import { isValidDateFormat, memberInsertValues, MEMBERSHIP_NUMBER_LOCK, toMaskedMember, withEncryptedBankDetails, type MemberWithMaskedBank } from './memberService'

export const IMPORT_TOKEN_TTL_MS = 15 * 60 * 1000
const MAX_PENDING = 50

export type RowStatus = 'create' | 'skip-duplicate' | 'error'
/** `field` is a column key (frontend: members.fields.*), `code` a reason the frontend translates (members.importDialog.reason.*) */
export type RowIssue = { field: string; code: string; params?: Record<string, string | number> }
export const WARNING_NO_EMAIL_NO_BIRTH_DATE = 'no_email_no_birth_date'
export type RowResult = {
  /** Position in the file, the header being 1 */
  row: number
  status: RowStatus
  issues: RowIssue[]
  /** Row is imported, but cannot be matched against duplicates later (codes) */
  warnings: string[]
  /** Skipped rows: matches an existing member or an earlier row */
  duplicateOf?: { kind: 'existing' | 'file'; row?: number; by: 'email' | 'name_birth_date' }
  /** Just enough to recognise the row in the preview */
  preview: { membershipNumber: string | null; firstName: string; lastName: string; email: string | null; startDate: string | null }
}
export type Counts = { total: number; create: number; skipDuplicate: number; error: number; warning: number }
export type DryRunResult = { token: string; expiresAt: string; counts: Counts; rows: RowResult[] }

type Pending = {
  uid: string
  expiresAt: number
  counts: Counts
  rows: RowResult[]
  toCreate: Array<{ row: number; values: Record<string, any> }>
  committing: boolean
}

const pending = new Map<string, Pending>()

// Remembers who an expired token belonged to so the answer can be "expired", not "unknown"
const expired = new Map<string, string>()

function purge(now: number): void {
  for (const [key, entry] of pending) {
    if (entry.expiresAt <= now) {
      expired.set(key, entry.uid)
      pending.delete(key)
    }
  }
  while (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value as string)
  while (expired.size > 200) expired.delete(expired.keys().next().value as string)
}

// Expired entries hold personal data: drop them even when nobody calls
setInterval(() => purge(Date.now()), 60_000).unref()

/** The unit tests reset the store between cases */
export function clearPendingImports(): void {
  pending.clear()
  expired.clear()
}

export class ImportTokenError extends HTTPException {
  constructor(status: 404 | 409 | 410, message: string) {
    super(status, { message })
  }
}

// ---------- cell parsing ----------

const empty = (v: string | undefined): boolean => v === undefined || v.trim() === ''

/** YYYY-MM-DD or D.M.YYYY (what a German spreadsheet writes); a real calendar day or null */
export function parseDate(raw: string): string | null {
  const text = raw.trim()
  let iso = text
  const german = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text)
  if (german) iso = `${german[3]}-${german[2]!.padStart(2, '0')}-${german[1]!.padStart(2, '0')}`
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) && isValidDateFormat(iso) ? iso : null
}

function parseBool(raw: string): boolean | null {
  const v = raw.trim().toLowerCase()
  if (['true', '1', 'ja', 'yes', 'j', 'x', 'wahr'].includes(v)) return true
  if (['false', '0', 'nein', 'no', 'n', 'falsch', ''].includes(v)) return false
  return null
}

function parseMembershipType(raw: string): string | null {
  const v = raw.trim().toLowerCase()
  if (['', 'regular', 'regulär', 'regulaer', 'ordentlich'].includes(v)) return 'regular'
  if (['supporting', 'fördermitglied', 'foerdermitglied'].includes(v)) return 'supporting'
  if (['honorary', 'ehrenmitglied'].includes(v)) return 'honorary'
  return null
}

function parsePayment(raw: string): string | null {
  const v = raw.trim().toLowerCase()
  if (['', 'direct_debit', 'lastschrift', 'sepa'].includes(v)) return 'direct_debit'
  if (['transfer', 'überweisung', 'ueberweisung'].includes(v)) return 'transfer'
  return null
}

const DATE_KEYS: ColumnKey[] = ['birthDate', 'membershipStartDate', 'membershipEndDate', 'sepaMandateSignedOn', 'applicationSignatureDate']
const PHONE_KEYS: ColumnKey[] = ['phoneLandline', 'phoneMobile']
const headerOf = (key: ColumnKey): string => COLUMNS.find((c) => c.key === key)?.header ?? key

// Column widths of the members table: a longer value would fail the commit
const DB_COLUMNS = getTableColumns(members) as unknown as Record<string, { length?: number }>

type Cells = Partial<Record<ColumnKey, string>>

/** One row to insert values, or the problems; the same schema as the board form */
export function validateRow(cells: Cells): { values?: Record<string, any>; issues: RowIssue[] } {
  const issues: RowIssue[] = []
  const bad = (key: ColumnKey, code: string, params?: RowIssue['params']): void => {
    issues.push(params ? { field: key, code, params } : { field: key, code })
  }
  const text = (key: ColumnKey): string | null => (empty(cells[key]) ? null : cells[key]!.trim())

  const candidate: Record<string, unknown> = {}
  for (const c of COLUMNS) {
    const v = text(c.key)
    if (v !== null) candidate[c.key] = v
  }

  for (const key of DATE_KEYS) {
    const v = text(key)
    if (v === null) continue
    const iso = parseDate(v)
    if (iso) candidate[key] = iso
    else {
      bad(key, 'invalid_date')
      delete candidate[key]
    }
  }
  for (const key of PHONE_KEYS) {
    const v = text(key)
    if (v !== null) candidate[key] = normalisePhoneNumber(v)
  }
  if (typeof candidate['country'] === 'string') candidate['country'] = candidate['country'].toUpperCase()

  const type = parseMembershipType(cells.membershipType ?? '')
  if (type) candidate['membershipType'] = type
  else {
    bad('membershipType', 'unknown_type')
    delete candidate['membershipType']
  }
  const honorary = parseBool(cells.isHonoraryMember ?? '')
  if (honorary === null) bad('isHonoraryMember', 'unknown_boolean')
  else candidate['isHonoraryMember'] = honorary
  const method = parsePayment(cells.paymentMethod ?? '')
  if (method) candidate['paymentMethod'] = method
  else {
    bad('paymentMethod', 'unknown_payment_method')
    delete candidate['paymentMethod']
  }

  // Bank details are only kept for direct debit; a transfer row's are dropped, so they are not judged
  if (method !== 'transfer') {
    const iban = text('iban')
    if (iban !== null) {
      const compact = electronicFormatIBAN(iban) ?? iban
      if (!isValidIBAN(compact)) {
        bad('iban', 'invalid_iban')
        delete candidate['iban']
      } else candidate['iban'] = compact
    }
    const bic = text('bic')
    if (bic !== null) {
      const compact = bic.replace(/\s+/g, '').toUpperCase()
      if (!isValidBIC(compact)) {
        bad('bic', 'invalid_bic')
        delete candidate['bic']
      } else candidate['bic'] = compact
    }
  }

  const parsed = InsertMember.safeParse(candidate)
  const alreadyBad = new Set(issues.map((i) => i.field))
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as ColumnKey | undefined
      if (!key || !COLUMNS.some((c) => c.key === key)) {
        issues.push({ field: 'row', code: 'invalid' })
        continue
      }
      if (alreadyBad.has(key)) continue
      alreadyBad.add(key)
      const missing = empty(cells[key]) && COLUMNS.find((c) => c.key === key)?.required
      bad(key, missing ? 'required' : zodCode(key, issue.message))
    }
  }
  if (!parsed.success || issues.length) return { issues }

  const values: Record<string, any> = { ...parsed.data }
  for (const [name, column] of Object.entries(DB_COLUMNS)) {
    const v = values[name]
    if (column.length && typeof v === 'string' && v.length > column.length) {
      const col = COLUMNS.find((c) => c.key === name)
      issues.push({ field: col?.key ?? name, code: 'too_long', params: { max: column.length } })
    }
  }
  if (issues.length) return { issues }
  for (const [k, v] of Object.entries(values)) if (v === undefined) delete values[k]
  return { values, issues }
}

/** The form schema's message, as a code the frontend translates */
function zodCode(key: ColumnKey, message: string): string {
  if (key === 'emailPrivate' || key === 'emailUniversity') return 'invalid_email'
  if (key === 'phoneLandline' || key === 'phoneMobile') return 'invalid_phone'
  if (key === 'country') return 'invalid_country'
  if (key === 'sepaMandateSignedOn') return /future/i.test(message) ? 'mandate_future' : /before/i.test(message) ? 'mandate_too_old' : 'invalid_date'
  if (/date/i.test(message)) return 'invalid_date'
  return 'invalid'
}

/** German texts for the error report (the dialog translates the codes itself) */
const REASON_DE: Record<string, string> = {
  required: 'Pflichtfeld',
  invalid: 'Ungültiger Wert',
  invalid_date: 'Kein echtes Datum (TT.MM.JJJJ oder JJJJ-MM-TT)',
  invalid_email: 'Ungültige E-Mail-Adresse',
  invalid_phone: 'Ungültige Telefonnummer (internationales Format, z. B. +49 …)',
  invalid_country: 'Ländercode mit zwei Buchstaben erwartet (z. B. DE)',
  invalid_iban: 'Ungültige IBAN',
  invalid_bic: 'Ungültige BIC',
  unknown_type: 'Unbekannter Typ (regular, supporting, honorary)',
  unknown_boolean: 'ja oder nein erwartet',
  unknown_payment_method: 'Unbekannte Zahlungsweise (direct_debit, transfer)',
  mandate_future: 'Das Datum darf nicht in der Zukunft liegen',
  mandate_too_old: 'Das Datum liegt vor dem Start der SEPA-Lastschrift',
  too_long: 'Zu lang',
  number_in_use: 'Mitgliedsnummer bereits vergeben',
  [WARNING_NO_EMAIL_NO_BIRTH_DATE]: 'Weder E-Mail noch Geburtsdatum: spätere Duplikate werden nicht erkannt',
}

// ---------- duplicates ----------

/** Comparison form: NFC (ä as one or two code points), inner whitespace collapsed, lower case */
const lower = (v: string | null | undefined): string => (v ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()

type Existing = {
  emails: Set<string>
  names: Set<string>
  numbers: Set<string>
}

type ExistingSource = Pick<typeof db, 'select'>

async function loadExisting(source: ExistingSource): Promise<Existing> {
  const rows = await source
    .select({
      firstName: members.firstName,
      lastName: members.lastName,
      birthDate: members.birthDate,
      emailPrivate: members.emailPrivate,
      emailUniversity: members.emailUniversity,
      membershipNumber: members.membershipNumber,
    })
    .from(members)
  const existing: Existing = { emails: new Set(), names: new Set(), numbers: new Set() }
  for (const r of rows) {
    for (const e of [r.emailPrivate, r.emailUniversity]) if (lower(e)) existing.emails.add(lower(e))
    if (r.birthDate) existing.names.add(nameKey(r.firstName, r.lastName, r.birthDate))
    if (r.membershipNumber) existing.numbers.add(r.membershipNumber)
  }
  return existing
}

const nameKey = (first: string, last: string, birth: string): string => `${lower(first)}\u0000${lower(last)}\u0000${birth}`

function emailsOf(values: Record<string, any>): string[] {
  return [values['emailPrivate'], values['emailUniversity']].map(lower).filter(Boolean)
}

/** Existing-member duplicate of a validated row, or null */
function existingDuplicate(values: Record<string, any>, existing: Existing): RowResult['duplicateOf'] | null {
  if (emailsOf(values).some((e) => existing.emails.has(e))) return { kind: 'existing', by: 'email' }
  if (values['birthDate'] && existing.names.has(nameKey(values['firstName'], values['lastName'], values['birthDate']))) {
    return { kind: 'existing', by: 'name_birth_date' }
  }
  return null
}

// ---------- dry run ----------

export async function dryRun(bytes: Uint8Array, operatorUid: string, now = Date.now()): Promise<DryRunResult> {
  if (bytes.length > MAX_IMPORT_BYTES) throw new HTTPException(StatusCodes.REQUEST_TOO_LONG, { message: 'The file is larger than 1 MB' })
  let parsed
  try {
    parsed = readMemberCsv(bytes)
  } catch (err) {
    if (err instanceof CsvError) {
      throw new HTTPException(StatusCodes.BAD_REQUEST, {
        message: err.detail?.length ? `${err.message}: ${err.detail.join(', ')}` : err.message,
      })
    }
    throw err
  }
  if (parsed.rows.length === 0) throw new HTTPException(StatusCodes.BAD_REQUEST, { message: 'The file has no data rows' })

  const existing = await loadExisting(db)
  const seenEmails = new Map<string, number>()
  const seenNames = new Map<string, number>()
  const seenNumbers = new Set<string>()
  const results: RowResult[] = []
  const toCreate: Pending['toCreate'] = []

  for (const { line, cells } of parsed.rows) {
    const { values, issues } = validateRow(cells)
    const preview: RowResult['preview'] = {
      membershipNumber: cells.membershipNumber || null,
      firstName: (cells.firstName ?? '').slice(0, 100),
      lastName: (cells.lastName ?? '').slice(0, 100),
      email: cells.emailPrivate || cells.emailUniversity || null,
      startDate: values?.['membershipStartDate'] ?? (cells.membershipStartDate || null),
    }
    if (!values) {
      results.push({ row: line, status: 'error', issues, warnings: [], preview })
      continue
    }

    const number = values['membershipNumber'] as string | null | undefined
    if (number && (existing.numbers.has(number) || seenNumbers.has(number))) {
      results.push({ row: line, status: 'error', issues: [{ field: 'membershipNumber', code: 'number_in_use' }], preview, warnings: [] })
      continue
    }

    let duplicateOf = existingDuplicate(values, existing) ?? undefined
    if (!duplicateOf) {
      for (const e of emailsOf(values)) {
        const first = seenEmails.get(e)
        if (first) duplicateOf = { kind: 'file', row: first, by: 'email' }
      }
      const nk = values['birthDate'] ? nameKey(values['firstName'], values['lastName'], values['birthDate']) : null
      if (!duplicateOf && nk && seenNames.has(nk)) duplicateOf = { kind: 'file', row: seenNames.get(nk), by: 'name_birth_date' }
    }
    if (duplicateOf) {
      results.push({ row: line, status: 'skip-duplicate', issues: [], warnings: [], duplicateOf, preview })
      continue
    }

    for (const e of emailsOf(values)) seenEmails.set(e, line)
    if (values['birthDate']) seenNames.set(nameKey(values['firstName'], values['lastName'], values['birthDate']), line)
    if (number) seenNumbers.add(number)
    const warnings = emailsOf(values).length === 0 && !values['birthDate'] ? [WARNING_NO_EMAIL_NO_BIRTH_DATE] : []
    results.push({ row: line, status: 'create', issues: [], warnings, preview })
    // The row as it will be stored: bank details already encrypted, so the token map never holds an IBAN
    const { sepaMandateSignedOn, ...rest } = values
    toCreate.push({ row: line, values: withEncryptedBankDetails(memberInsertValues(rest, { signedOn: sepaMandateSignedOn, source: 'board' })) })
  }

  const counts: Counts = {
    total: results.length,
    create: toCreate.length,
    skipDuplicate: results.filter((r) => r.status === 'skip-duplicate').length,
    error: results.filter((r) => r.status === 'error').length,
    warning: results.filter((r) => r.status === 'create' && r.warnings.length > 0).length,
  }

  purge(now)
  // One pending import per user: a new dry run replaces the previous one
  for (const [key, entry] of pending) if (entry.uid === operatorUid) pending.delete(key)
  const token = generateToken()
  pending.set(hashToken(token), { uid: operatorUid, expiresAt: now + IMPORT_TOKEN_TTL_MS, counts, rows: results, toCreate, committing: false })
  logger.info('Member CSV dry run', { operator: operatorUid, ...counts })
  return { token, expiresAt: new Date(now + IMPORT_TOKEN_TTL_MS).toISOString(), counts, rows: results }
}

/** The pending import of this token, or a 404 (unknown, or someone else's: the same answer) / 410 (expired) */
function lookup(token: string, operatorUid: string, now: number): [string, Pending] {
  purge(now)
  const key = hashToken(token)
  const entry = pending.get(key)
  if (!entry || entry.uid !== operatorUid) {
    throw new ImportTokenError(expired.get(key) === operatorUid ? 410 : 404, 'No such dry run: upload the file again')
  }
  return [key, entry]
}

/** CSV of the rows that are not imported (field and reason, no values except the names for orientation), formula-safe */
export function errorReportCsv(token: string, operatorUid: string, now = Date.now()): string {
  const [, entry] = lookup(token, operatorUid, now)
  const lines: unknown[][] = [['Zeile', 'Status', 'Vorname', 'Nachname', 'Feld', 'Grund']]
  const field = (key: string): string => (key === 'row' ? '' : headerOf(key as ColumnKey))
  for (const r of entry.rows) {
    const who = [r.row, r.status === 'error' ? 'Fehler' : r.status === 'skip-duplicate' ? 'Duplikat' : 'Hinweis', r.preview.firstName, r.preview.lastName]
    if (r.status === 'skip-duplicate') {
      const of = r.duplicateOf?.kind === 'file' ? `Zeile ${r.duplicateOf.row}` : 'bestehendes Mitglied'
      lines.push([...who, '', `Gleiche ${r.duplicateOf?.by === 'email' ? 'E-Mail' : 'Name und Geburtsdatum'} wie ${of}`])
    } else if (r.status === 'error') {
      for (const i of r.issues) lines.push([...who, field(i.field), REASON_DE[i.code] ?? REASON_DE['invalid']!])
    } else for (const w of r.warnings) lines.push([...who, '', REASON_DE[w] ?? w])
  }
  return toCsv(lines)
}

// ---------- commit ----------

export class ImportConflict extends HTTPException {
  constructor(message = 'The members changed since the dry run: upload the file again') {
    super(StatusCodes.CONFLICT, { message })
  }
}

export const INSERT_CHUNK = 500

/**
 * Imports exactly the previewed rows in one transaction. Duplicates and
 * membership numbers are checked again inside it: anyone who created a
 * member since the dry run turns the commit into a 409 instead of a double.
 */
export async function commitImport(
  token: string,
  operatorUid: string,
  options: { now?: number; chunkSize?: number } = {}
): Promise<{ counts: Counts; created: MemberWithMaskedBank[] }> {
  const now = options.now ?? Date.now()
  const [key, entry] = lookup(token, operatorUid, now)
  if (entry.committing) throw new ImportTokenError(409, 'This import is already running')
  entry.committing = true
  try {
    const created = await db.transaction(async (tx) => {
      // Serialises with other number generation (generateMembershipNumber) until commit
      await tx.execute(sql`select pg_advisory_xact_lock(${MEMBERSHIP_NUMBER_LOCK})`)
      const existing = await loadExisting(tx as unknown as ExistingSource)
      for (const { values } of entry.toCreate) {
        const number = values['membershipNumber'] as string | null | undefined
        if (existingDuplicate(values, existing) || (number && existing.numbers.has(number))) throw new ImportConflict()
      }

      // Rows without a number continue after the highest numeric one (database and file)
      const numeric = [...existing.numbers, ...entry.toCreate.map((r) => r.values['membershipNumber'] as string | undefined)]
        .filter((n): n is string => typeof n === 'string' && /^\d{1,9}$/.test(n))
        .map(Number)
      let next = Math.max(0, ...numeric) + 1
      const rows = entry.toCreate.map(({ values }) => ({ ...values, membershipNumber: values['membershipNumber'] || String(next++) }))

      const out: MemberWithMaskedBank[] = []
      const size = options.chunkSize ?? INSERT_CHUNK
      for (let i = 0; i < rows.length; i += size) {
        const inserted = await tx
          .insert(members)
          .values(rows.slice(i, i + size) as (typeof members.$inferInsert)[])
          .returning()
        out.push(...inserted.map(toMaskedMember))
      }
      return out
    })
    pending.delete(key)
    useAuditLog().logMembersImported(
      { total: entry.counts.total, created: created.length, skippedDuplicates: entry.counts.skipDuplicate, errors: entry.counts.error },
      created.map((m) => m.id),
      operatorUid
    )
    return { counts: { ...entry.counts, create: created.length }, created }
  } catch (err) {
    if (err instanceof HTTPException) throw err
    if (isUniqueViolation(err)) throw new ImportConflict('A member was created meanwhile: run the import again')
    // Rolled back: nothing was written and the token stays usable. No row data in the log.
    logger.error('Member CSV import failed and was rolled back', { err: err instanceof Error ? err.name : 'unknown', rows: entry.toCreate.length })
    throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, { message: 'The import failed and nothing was imported' })
  } finally {
    entry.committing = false
  }
}
