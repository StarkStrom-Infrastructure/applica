// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The rules of the member form (create and edit), and the mapping of the
 * backend's validation errors back onto its fields.
 *
 * The format rules mirror the backend's zod schemas (`InsertMember` and
 * `UpdateMember` in backend/src/models/member.ts) - frontend and backend are
 * separate packages, so they can't share the schema itself. When a rule
 * changes there, change it here too. The required fields of the create form
 * are the form's own policy (stricter than the backend); editing requires
 * only what the database can't do without.
 *
 * It lives here rather than in the dialog so it can be tested without a
 * browser. Issues carry i18n keys, the dialog translates them.
 */

/** Every field of the form, in the order it is rendered - the first issue is the topmost field */
export const MEMBER_FORM_FIELDS = [
  'membershipNumber',
  'firstName',
  'lastName',
  'birthDate',
  'faculty',
  'studentId',
  'street',
  'houseNumber',
  'postalCode',
  'city',
  'country',
  'phoneLandline',
  'phoneMobile',
  'emailUniversity',
  'emailPrivate',
  'membershipType',
  'membershipStartDate',
  'membershipEndDate',
  'applicationSignaturePlace',
  'applicationSignatureDate',
  'paymentMethod',
  'sepaMandateSignedOn',
  'accountHolder',
  'iban',
  'bic',
  'courseId',
  'courseOther',
  'degree',
  'semester',
  'fields',
  'notes',
] as const

export type MemberFormField = (typeof MEMBER_FORM_FIELDS)[number]
export type MemberFormMode = 'create' | 'edit'

/** Fields the edit form doesn't show */
const CREATE_ONLY_FIELDS = new Set<MemberFormField>(['courseId', 'courseOther', 'degree', 'semester', 'fields'])
/** Fields the create form doesn't show */
const EDIT_ONLY_FIELDS = new Set<MemberFormField>(['membershipEndDate'])

export function memberFormFields(mode: MemberFormMode): MemberFormField[] {
  const hidden = mode === 'create' ? EDIT_ONLY_FIELDS : CREATE_ONLY_FIELDS
  return MEMBER_FORM_FIELDS.filter((field) => !hidden.has(field))
}

/** The i18n key of a field's label */
export function memberFieldLabelKey(field: MemberFormField): string {
  return field === 'fields' ? 'members.fields.fieldsMultiselect' : `members.fields.${field}`
}

export type MemberFieldIssue = {
  field: MemberFormField
  /** i18n key; the dialog passes the field's label as `{field}` */
  key: string
  params?: Record<string, string>
}

// backend: phoneValidator - trimmed, a leading +, at least 8 digits
const PHONE_PATTERN = /^\+\d[\d\s\-()]+$/
// backend: z.string().trim().email() - zod's default email pattern
const EMAIL_PATTERN = /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/
// backend: every date field, YYYY-MM-DD
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
// backend: degree max(50)
const DEGREE_MAX_LENGTH = 50
// backend: services/sepaMandate - SEPA direct debit started on this day
export const SEPA_DD_START = '2009-11-02'
const DAY_MS = 24 * 60 * 60 * 1000

/** i18n key of what is wrong with a mandate date (a real day, not in the future, not before SEPA), or null */
export function mandateDateErrorKey(value: string, now = new Date()): string | null {
  const parsed = new Date(`${value}T00:00:00Z`)
  if (!DATE_PATTERN.test(value) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return 'validation.invalidFormat'
  }
  // One day of slack for time zones, as in the backend
  if (parsed.getTime() > now.getTime() + DAY_MS) return 'members.form.errors.mandateDateFuture'
  if (value < SEPA_DD_START) return 'members.form.errors.mandateDateTooOld'
  return null
}

export function isValidMemberPhone(value: string): boolean {
  const phone = value.trim()
  return PHONE_PATTERN.test(phone) && phone.replace(/\D/g, '').length >= 8
}

export function isValidMemberEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim())
}

/** The form's values, as loosely as the dialog keeps them */
export type MemberFormValues = Partial<Record<MemberFormField, unknown>>

export type MemberValidationOptions = {
  mode: MemberFormMode
  /**
   * Editing: the stored bank details are being removed, so whatever is in
   * the IBAN field is not sent and not checked
   */
  removeBankDetails?: boolean
  /** False for field leaders: bank details are the board's, so they are neither required nor checked */
  bankDetails?: boolean
  /**
   * The i18n key of what is wrong with an IBAN, or null when it is fine -
   * injected so this file needs no IBAN library of its own
   */
  ibanErrorKey: (iban: string) => string | null
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
const isEmpty = (value: unknown): boolean =>
  value === null || value === undefined || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && value.length === 0)

/**
 * All issues of the form, at most one per field, in the order the fields
 * are rendered. An empty list means the form can be sent.
 */
export function validateMemberForm(form: MemberFormValues, options: MemberValidationOptions): MemberFieldIssue[] {
  const { mode } = options
  const creating = mode === 'create'
  // Student-specific fields are only mandatory when creating a regular
  // member; supporting/honorary members (e.g. professors) often have none
  const isStudent = creating && form.membershipType === 'regular'
  // Paying by transfer: no bank details are asked for, sent or checked
  const byTransfer = form.paymentMethod === 'transfer'
  const issues = new Map<MemberFormField, MemberFieldIssue>()

  const flag = (field: MemberFormField, key: string, params?: Record<string, string>): void => {
    if (!issues.has(field)) issues.set(field, params ? { field, key, params } : { field, key })
  }
  const requireValue = (field: MemberFormField, when = true): void => {
    if (when && isEmpty(form[field])) flag(field, 'validation.required')
  }

  // Required - editing needs only what the database can't do without, so a
  // record imported without e.g. a signature date can still be changed
  requireValue('firstName')
  requireValue('lastName')
  requireValue('membershipStartDate')
  if (creating) {
    requireValue('membershipNumber')
    requireValue('birthDate')
    requireValue('faculty', isStudent)
    requireValue('studentId', isStudent)
    requireValue('street')
    requireValue('houseNumber')
    requireValue('postalCode')
    requireValue('city')
    if (isEmpty(form.phoneMobile) && isEmpty(form.phoneLandline)) {
      flag('phoneMobile', 'members.form.errors.atLeastOnePhoneRequired')
    }
    if (isEmpty(form.emailUniversity) && isEmpty(form.emailPrivate)) {
      flag('emailUniversity', 'members.form.errors.atLeastOneEmailRequired')
    } else if (isStudent && isEmpty(form.emailUniversity)) {
      flag('emailUniversity', 'members.form.errors.universityEmailRequiredForStudents')
    }
    requireValue('membershipType')
    requireValue('applicationSignaturePlace')
    requireValue('applicationSignatureDate')
    requireValue('paymentMethod')
    const bank = options.bankDetails !== false && !byTransfer
    requireValue('accountHolder', bank)
    requireValue('iban', bank)
    requireValue('bic', bank)
    requireValue('courseId', isStudent)
    // 0 is the dialog's "other course" choice, which needs the free text
    requireValue('courseOther', isStudent && form.courseId === 0)
    requireValue('degree', isStudent)
    requireValue('fields', isStudent)
  }

  // Formats, wherever a value is given
  for (const field of ['phoneLandline', 'phoneMobile'] as const) {
    if (text(form[field]) && !isValidMemberPhone(text(form[field]))) {
      flag(field, 'members.form.errors.invalidPhoneFormat')
    }
  }
  for (const field of ['emailUniversity', 'emailPrivate'] as const) {
    if (text(form[field]) && !isValidMemberEmail(text(form[field]))) {
      flag(field, 'members.form.errors.invalidEmail')
    }
  }
  if (!byTransfer && text(form.sepaMandateSignedOn)) {
    const key = mandateDateErrorKey(text(form.sepaMandateSignedOn))
    if (key) flag('sepaMandateSignedOn', key)
  }
  // backend: country is an upper-case ISO 3166 alpha-2 code
  if (text(form.country) && !/^[A-Z]{2}$/.test(text(form.country))) flag('country', 'members.form.errors.invalidCountry')
  const dateFields: MemberFormField[] = ['birthDate', 'membershipStartDate', 'applicationSignatureDate']
  if (!creating) dateFields.push('membershipEndDate')
  for (const field of dateFields) {
    if (text(form[field]) && !DATE_PATTERN.test(text(form[field]))) {
      flag(field, 'validation.invalidFormat')
    }
  }
  if (creating && text(form.degree).length > DEGREE_MAX_LENGTH) {
    flag('degree', 'members.form.errors.tooLong', { max: String(DEGREE_MAX_LENGTH) })
  }

  // IBAN: editing never shows the stored one, so an empty field keeps it.
  // The masked value (DE89 **** 3000) can't be sent back - the backend
  // refuses it so it can't overwrite the real IBAN.
  const iban = text(form.iban)
  if (iban && options.bankDetails !== false && !byTransfer && !(mode === 'edit' && options.removeBankDetails)) {
    if (iban.includes('*')) {
      flag('iban', 'members.form.errors.maskedIban')
    } else {
      const key = options.ibanErrorKey(iban)
      if (key) flag('iban', key)
    }
  }

  const visible = memberFormFields(mode)
  return visible.filter((field) => issues.has(field)).map((field) => issues.get(field)!)
}

/** One entry of the backend's `errors` list */
type ServerIssue = { path: string; message: string; code?: string }

/**
 * The backend answers a 400 with `{ message, errors: [{ path, message, code }] }`;
 * older versions only sent zod's error with the issues as a JSON string in
 * `error.message`. Both are read.
 */
function serverIssuesOf(data: unknown): ServerIssue[] {
  const body = data as { errors?: unknown; error?: { message?: unknown } } | null | undefined
  let raw: unknown = body?.errors
  if (!Array.isArray(raw) && typeof body?.error?.message === 'string') {
    try {
      raw = JSON.parse(body.error.message)
    } catch {
      raw = undefined
    }
  }
  if (!Array.isArray(raw)) return []

  return raw.map((issue: any) => ({
    path: Array.isArray(issue?.path) ? issue.path.join('.') : String(issue?.path ?? ''),
    message: typeof issue?.message === 'string' ? issue.message : '',
    code: typeof issue?.code === 'string' ? issue.code : undefined,
  }))
}

const PHONE_FIELDS = new Set<string>(['phoneLandline', 'phoneMobile'])
const EMAIL_FIELDS = new Set<string>(['emailUniversity', 'emailPrivate'])
const DATE_FIELDS = new Set<string>(['birthDate', 'membershipStartDate', 'membershipEndDate', 'applicationSignatureDate'])

function keyForServerIssue(field: MemberFormField, issue: ServerIssue): Pick<MemberFieldIssue, 'key' | 'params'> {
  if (PHONE_FIELDS.has(field)) return { key: 'members.form.errors.invalidPhoneFormat' }
  if (EMAIL_FIELDS.has(field)) return { key: 'members.form.errors.invalidEmail' }
  if (DATE_FIELDS.has(field) && issue.code !== 'too_small') return { key: 'validation.invalidFormat' }
  if (field === 'sepaMandateSignedOn') {
    if (/future/i.test(issue.message)) return { key: 'members.form.errors.mandateDateFuture' }
    if (/before/i.test(issue.message)) return { key: 'members.form.errors.mandateDateTooOld' }
    return { key: 'validation.invalidFormat' }
  }
  if (field === 'country') return { key: 'members.form.errors.invalidCountry' }
  if (field === 'iban') {
    return { key: issue.message.includes('*') ? 'members.form.errors.maskedIban' : 'validation.iban.invalid' }
  }
  if (issue.code === 'too_small' || issue.code === 'invalid_type') return { key: 'validation.required' }
  // Anything else: the backend's own words, under the field they belong to
  return { key: 'members.form.errors.rejectedByServer', params: { message: issue.message } }
}

/**
 * Maps a 400 from the backend onto the form's fields. `unmatched` holds the
 * issues for fields the form doesn't show (as "path: message"), which the
 * caller has to show some other way.
 */
export function mapServerValidationErrors(
  data: unknown,
  mode: MemberFormMode
): { issues: MemberFieldIssue[]; unmatched: string[] } {
  const visible = new Set<string>(memberFormFields(mode))
  const byField = new Map<MemberFormField, MemberFieldIssue>()
  const unmatched: string[] = []

  for (const issue of serverIssuesOf(data)) {
    const field = issue.path.split('.')[0] ?? ''
    if (!visible.has(field)) {
      unmatched.push(issue.path ? `${issue.path}: ${issue.message}` : issue.message)
      continue
    }
    const formField = field as MemberFormField
    if (!byField.has(formField)) {
      byField.set(formField, { field: formField, ...keyForServerIssue(formField, issue) })
    }
  }

  const issues = MEMBER_FORM_FIELDS.filter((field) => byField.has(field)).map((field) => byField.get(field)!)
  return { issues, unmatched }
}
