import { db } from '../db/index'
import { isUniqueViolation } from '../db/errors'
import { members, memberFields, dunningCases, membershipApplications } from '../db/schema'
import { eq, or, ilike, isNull, isNotNull, and, sql, desc, inArray, ne, type SQL } from 'drizzle-orm'
import type {
  RawMember,
  InsertMemberType,
  InsertMemberImportType,
  UpdateMemberType,
  MemberFilterType,
} from '../models/member'
import { clearBankDetailsForTransfer } from '../models/member'
import type { LdapUserUpdate } from '../models/ldapUser'
import { logger } from '../common/logger'
import { normalisePhoneNumber } from '../common/phone'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { useAuditLog } from './auditLog'
import { sendEmail } from './emailService'
import { authentikEnabled, enqueueWelcomeMail } from './authentikRecovery'
import { getLdapClient, safeUnbind, ldapConfig } from '../ldap'
import { Client, Change, Attribute } from 'ldapts'
import { z } from 'zod'
import * as ldapUserService from './ldapUserService'
import { deleteAuthentikUser } from './authentikUsers'
import { normalizeSpecialCharacters, randomPassword } from '../common/util'
import { encrypt, decryptSafe, maskIban } from '../common/crypto'

type CreateLdapUserOptions = {
  failSilently?: boolean
}

/**
 * Bank details are encrypted at rest. Everything that leaves this service
 * goes through here: the list and the detail view only ever carry a masked
 * IBAN, the readable one is handed out by getBankDetails() alone.
 */
/**
 * The entryUUID of the LDAP entry a member is being linked to. Best effort:
 * without it the link is stored unstamped and getOwnMember stamps it on the
 * next successful lookup.
 */
async function entryUuidOf(ldapUid: string, existing?: Client): Promise<string | null> {
  let client = existing
  try {
    client ??= await getLdapClient()
    return await ldapUserService.getLdapEntryUuid(client, ldapUid)
  } catch (err) {
    logger.warn('Could not read the LDAP entryUUID for a link', { ldapUid, err: String(err) })
    return null
  } finally {
    if (!existing) await safeUnbind(client)
  }
}

export type MemberWithMaskedBank = Omit<RawMember, 'iban' | 'bic' | 'ibanEncrypted' | 'bicEncrypted'> & {
  ibanMasked: string | null
  bic: string | null
}

/** What LDAP matching and user creation need of a member */
export type MemberIdentity = Pick<
  RawMember,
  'id' | 'firstName' | 'lastName' | 'emailUniversity' | 'emailPrivate' | 'ldapUid' | 'membershipNumber'
>

function toMaskedMember(member: RawMember): MemberWithMaskedBank {
  const { iban, bic, ibanEncrypted, bicEncrypted, ...rest } = member
  return {
    ...rest,
    // iban/bic are the old plaintext columns, still filled until the
    // startup migration has run
    ibanMasked: maskIban(decryptSafe(ibanEncrypted) ?? iban),
    bic: decryptSafe(bicEncrypted) ?? bic,
  }
}

/** Splits incoming bank details into the encrypted columns */
function withEncryptedBankDetails<T extends Record<string, unknown>>(data: T): T {
  const result: Record<string, unknown> = { ...data }

  if ('iban' in data) {
    result['ibanEncrypted'] = data['iban'] ? encrypt(String(data['iban'])) : null
    result['iban'] = null
  }

  if ('bic' in data) {
    result['bicEncrypted'] = data['bic'] ? encrypt(String(data['bic'])) : null
    result['bic'] = null
  }

  return result as T
}

/**
 * The readable bank details, for the SEPA export and the CSV export that
 * deliberately includes them. Every call is audited by the route.
 */
export async function getBankDetails(): Promise<
  Array<{ id: number; membershipNumber: string | null; accountHolder: string | null; iban: string | null; bic: string | null }>
> {
  const rows = await db
    .select({
      id: members.id,
      membershipNumber: members.membershipNumber,
      accountHolder: members.accountHolder,
      iban: members.iban,
      bic: members.bic,
      ibanEncrypted: members.ibanEncrypted,
      bicEncrypted: members.bicEncrypted,
    })
    .from(members)

  return rows.map((row) => ({
    id: row.id,
    membershipNumber: row.membershipNumber,
    accountHolder: row.accountHolder,
    iban: decryptSafe(row.ibanEncrypted) ?? row.iban,
    bic: decryptSafe(row.bicEncrypted) ?? row.bic,
  }))
}

/**
 * One-off migration at startup: encrypts bank details that are still in the
 * old plaintext columns and empties those. Idempotent, so it can run on
 * every start until the columns are dropped in a later release.
 */
export async function encryptPlaintextBankDetails(): Promise<number> {
  const rows = await db
    .select({ id: members.id, iban: members.iban, bic: members.bic })
    .from(members)
    .where(or(sql`${members.iban} is not null`, sql`${members.bic} is not null`))

  for (const row of rows) {
    await db
      .update(members)
      .set({
        ibanEncrypted: row.iban ? encrypt(row.iban) : undefined,
        bicEncrypted: row.bic ? encrypt(row.bic) : undefined,
        iban: null,
        bic: null,
      })
      .where(eq(members.id, row.id))
  }

  if (rows.length > 0) {
    logger.info('Bank details of existing members encrypted', { count: rows.length })
  }

  return rows.length
}

/** Active: no end date, or one that is still ahead (ends after today) */
function activeMemberCondition(): SQL {
  return sql`(${members.membershipEndDate} IS NULL OR ${members.membershipEndDate} > current_date)`
}

/** Postgres error fields; Drizzle 0.45 wraps driver errors, the original is on `cause` */
export function pgErrorCode(err: any): string | undefined {
  return err?.cause?.code ?? err?.code
}

export function pgErrorConstraint(err: any): string | undefined {
  return err?.cause?.constraint_name ?? err?.cause?.constraint ?? err?.constraint_name ?? err?.constraint
}

/**
 * Generate next membership number by finding the highest numeric membership number
 */
async function generateMembershipNumber(): Promise<string> {
  try {
    const allMembers = await db.select({ membershipNumber: members.membershipNumber }).from(members)
    
    // Extract numeric membership numbers
    const numbers = allMembers
      .map(m => m.membershipNumber)
      .filter((m): m is string => m !== null && /^\d+$/.test(m))
      .map(m => parseInt(m, 10))
    
    const maxNumber = numbers.length > 0 ? Math.max(...numbers) : 0
    return String(maxNumber + 1)
  } catch (err) {
    logger.warn('Failed to generate membership number, using timestamp', { err })
    return String(Date.now() % 1000000)
  }
}

/**
 * Get the next suggested membership number (exported for API use)
 */
export async function getNextMembershipNumber(): Promise<string> {
  return generateMembershipNumber()
}

/**
 * Get all members with optional filtering
 */
export async function getMembers(filter?: MemberFilterType): Promise<MemberWithMaskedBank[]> {
  try {
    let query = db.select().from(members).$dynamic()

    // Apply filters
    const conditions = []

    if (filter?.search) {
      const searchTerm = `%${filter.search}%`
      conditions.push(
        or(
          ilike(members.firstName, searchTerm),
          ilike(members.lastName, searchTerm),
          ilike(members.emailUniversity, searchTerm),
          ilike(members.emailPrivate, searchTerm),
          ilike(members.studentId, searchTerm)
        )
      )
    }

    if (filter?.membershipType) {
      conditions.push(eq(members.membershipType, filter.membershipType))
    }

    if (filter?.isHonoraryMember !== undefined) {
      conditions.push(eq(members.isHonoraryMember, filter.isHonoraryMember))
    }

    if (filter?.isActive !== undefined) {
      if (filter.isActive) {
        conditions.push(activeMemberCondition())
      } else {
        conditions.push(sql`${members.membershipEndDate} <= current_date`)
      }
    }

    if (conditions.length > 0) {
      query = query.where(and(...conditions))
    }

    const result = await query
      .limit(filter?.limit || 50)
      .orderBy(sql`(CASE WHEN ${members.membershipNumber} ~ '^[0-9]+$' THEN ${members.membershipNumber}::numeric END) DESC NULLS LAST`, desc(members.membershipNumber), desc(members.id), members.lastName, members.firstName)

    logger.info('Members fetched', { count: result.length })
    return result.map(toMaskedMember)
  } catch (err) {
    logger.error('Failed to fetch members', { err })
    throw new Error('Failed to fetch members', { cause: err })
  }
}

/**
 * Get a single member by ID
 */
export async function getMemberById(id: number): Promise<MemberWithMaskedBank | null> {
  try {
    const result = await db.select().from(members).where(eq(members.id, id)).limit(1)

    if (result.length === 0) {
      return null
    }

    logger.info('Member fetched by ID', { id })
    return toMaskedMember(result[0])
  } catch (err) {
    logger.error('Failed to fetch member by ID', { err, id })
    throw new Error('Failed to fetch member', { cause: err })
  }
}

/**
 * Get a member by LDAP UID
 */
export async function getMemberByLdapUid(ldapUid: string): Promise<MemberWithMaskedBank | null> {
  try {
    const result = await db
      .select()
      .from(members)
      .where(eq(members.ldapUid, ldapUid))
      .orderBy(members.id)
      .limit(1)

    if (result.length === 0) {
      return null
    }

    logger.info('Member fetched by LDAP UID', { ldapUid })
    return toMaskedMember(result[0])
  } catch (err) {
    logger.error('Failed to fetch member by LDAP UID', { err, ldapUid })
    throw new Error('Failed to fetch member', { cause: err })
  }
}

/** Every LDAP uid already linked to a member record */
export async function getLinkedLdapUids(): Promise<Set<string>> {
  const rows = await db.select({ ldapUid: members.ldapUid }).from(members).where(isNotNull(members.ldapUid))
  return new Set(rows.map((r) => r.ldapUid as string))
}

/** What a member may see of their own record: no notes, flags or other internals */
export type OwnMember = Pick<
  MemberWithMaskedBank,
  | 'membershipNumber' | 'firstName' | 'lastName'
  | 'street' | 'houseNumber' | 'postalCode' | 'city'
  | 'phoneLandline' | 'phoneMobile' | 'emailPrivate' | 'emailUniversity'
  | 'emergencyContactName' | 'emergencyContactPhone'
  | 'membershipType' | 'isHonoraryMember' | 'membershipStartDate' | 'membershipEndDate'
  | 'accountHolder' | 'ibanMasked' | 'bic' | 'paymentMethod'
>

/**
 * The uid is only a name: the stored entryUUID must be that of the entry
 * answering to it today. A record without one (linked before the column
 * existed) is stamped now; an account that was deleted and recreated under
 * the same uid is not the member.
 */
async function linkStillValid(row: RawMember, ldapUid: string): Promise<boolean> {
  const current = await entryUuidOf(ldapUid)
  if (!current) {
    logger.warn('Linked LDAP entry not readable, member link not honoured', { memberId: row.id })
    return false
  }
  if (!row.ldapEntryUuid) {
    await db.update(members).set({ ldapEntryUuid: current }).where(eq(members.id, row.id))
    return true
  }
  if (row.ldapEntryUuid !== current) {
    logger.warn('LDAP entry behind the linked uid changed, member link not honoured', { memberId: row.id })
    return false
  }
  return true
}

/** The member's own record, found only through the LDAP uid of the token */
export async function getOwnMember(ldapUid: string): Promise<OwnMember | null | 'ambiguous' | 'mismatch'> {
  // Two hits are enough to know: several records on one uid (the column has
  // no unique index yet, docs/7-todo.md) must never hand out an arbitrary one
  let rows
  try {
    rows = await db.select().from(members).where(eq(members.ldapUid, ldapUid)).orderBy(members.id).limit(2)
  } catch (err) {
    logger.error('Failed to fetch own member record', { err })
    throw new Error('Failed to fetch member', { cause: err })
  }
  if (rows.length === 0) return null
  if (rows.length > 1) {
    logger.warn('LDAP uid is linked to more than one member record', { count: rows.length })
    return 'ambiguous'
  }
  if (!(await linkStillValid(rows[0], ldapUid))) return 'mismatch'
  const m = toMaskedMember(rows[0])
  return {
    membershipNumber: m.membershipNumber,
    firstName: m.firstName,
    lastName: m.lastName,
    street: m.street,
    houseNumber: m.houseNumber,
    postalCode: m.postalCode,
    city: m.city,
    phoneLandline: m.phoneLandline,
    phoneMobile: m.phoneMobile,
    emailPrivate: m.emailPrivate,
    emailUniversity: m.emailUniversity,
    emergencyContactName: m.emergencyContactName,
    emergencyContactPhone: m.emergencyContactPhone,
    membershipType: m.membershipType,
    isHonoraryMember: m.isHonoraryMember,
    membershipStartDate: m.membershipStartDate,
    membershipEndDate: m.membershipEndDate,
    accountHolder: m.accountHolder,
    ibanMasked: m.ibanMasked,
    bic: m.bic,
    paymentMethod: m.paymentMethod,
  }
}

/**
 * Create a new member
 */
export async function createMember(data: InsertMemberType, locale: 'en' | 'de' = 'de'): Promise<MemberWithMaskedBank> {
  const { fields: fieldIds, ...rest } = data as any
  const memberData = clearBankDetailsForTransfer(rest, rest.paymentMethod)
  const hasExplicitMembershipNumber = Boolean(memberData.membershipNumber?.trim())
  const maxAttempts = hasExplicitMembershipNumber ? 1 : 3

  let lastError: unknown

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      // Auto-generate membershipNumber if not provided or if we need a retry after a collision
      if (!memberData.membershipNumber || attempt > 1) {
        memberData.membershipNumber = await generateMembershipNumber()
      }

      // Create the member - bank details go into the encrypted columns
      const result = await db.insert(members).values(withEncryptedBankDetails(memberData)).returning()
      const newMember = result[0]

      let ldapUid: string | undefined
      try {
        // Link fields if provided
        if (fieldIds && Array.isArray(fieldIds) && fieldIds.length > 0) {
          await linkMemberFields(newMember.id, fieldIds)
        }

        // Create LDAP user automatically
        ;({ uid: ldapUid } = await createLdapUser(newMember))
      } catch (stepErr) {
        // No half-created member: drop the row (field links cascade)
        try {
          await db.delete(members).where(eq(members.id, newMember.id))
        } catch (delErr) {
          logger.error('Failed to remove half-created member', { memberId: newMember.id, err: delErr })
        }
        throw stepErr
      }

      // Update member with LDAP UID if creation was successful
      if (ldapUid) {
        await db
          .update(members)
          .set({ ldapUid, ldapEntryUuid: await entryUuidOf(ldapUid), updatedAt: new Date() })
          .where(eq(members.id, newMember.id))

        // Send welcome email with password recovery link
        const emailAddress = newMember.emailPrivate || newMember.emailUniversity
        if (emailAddress) {
          // With authentik configured the mail waits until authentik knows
          // the user (its recovery link does nothing before); see
          // services/authentikRecovery.ts. A failed queueing sends it at once.
          let queued = false
          if (authentikEnabled()) {
            try {
              queued = await enqueueWelcomeMail(newMember.id)
            } catch (queueErr) {
              // Not the error itself: query parameters would carry the uid
              logger.error('Failed to queue welcome email', { errName: queueErr instanceof Error ? queueErr.name : 'unknown', memberId: newMember.id })
            }
          }
          if (!queued) {
            try {
              await sendEmail(emailAddress, ldapUid, locale)
              logger.info('Welcome email sent', { memberId: newMember.id })
            } catch (emailErr) {
              logger.error('Failed to send welcome email', { errName: emailErr instanceof Error ? emailErr.name : 'unknown', memberId: newMember.id })
              // Don't fail member creation if email fails
            }
          }
        }
      }

      logger.info('Member created', { id: newMember.id, ldapUid })
      return toMaskedMember({ ...newMember, ldapUid })
    } catch (err: any) {
      lastError = err

      const isMembershipNumberConflict =
        pgErrorCode(err) === '23505' &&
        pgErrorConstraint(err) === 'members_membership_number_unique'

      if (isMembershipNumberConflict && !hasExplicitMembershipNumber && attempt < maxAttempts) {
        logger.warn('Membership number collision during member creation, retrying', {
          attempt,
          membershipNumber: memberData.membershipNumber,
          firstName: memberData.firstName,
          lastName: memberData.lastName,
        })
        continue
      }

      if (isMembershipNumberConflict && hasExplicitMembershipNumber) {
        logger.warn('Explicit membership number already exists', {
          membershipNumber: memberData.membershipNumber,
          firstName: memberData.firstName,
          lastName: memberData.lastName,
        })
        throw new HTTPException(StatusCodes.CONFLICT, {
          message: `Membership number ${memberData.membershipNumber} already exists`,
        })
      }

      logger.error('Failed to create member', { err, data })
      throw new Error('Failed to create member', { cause: err })
    }
  }

  logger.error('Failed to create member after retries', { err: lastError, data })
  throw new Error('Failed to create member', { cause: lastError })
}

/** Rows per import request; the route rejects bigger files */
export const MAX_IMPORT_ROWS = 2000

/** A row that was not imported: its position and what is wrong, never its data */
export type ImportRowError = { row: number; message: string }

export class ImportRowsRejected extends Error {
  constructor(readonly total: number, readonly errors: ImportRowError[]) {
    super(`All ${total} rows failed validation`)
  }
}

const ImportEmail = z.string().trim().email()

/** Bulk create members from CSV import: the valid rows are imported, the others reported by row number */
export async function bulkCreateMembersFromImport(
  data: InsertMemberImportType[]
): Promise<{ created: MemberWithMaskedBank[]; errors: ImportRowError[] }> {
  try {
    if (data.length === 0) {
      return { created: [], errors: [] }
    }
    if (data.length > MAX_IMPORT_ROWS) {
      throw new HTTPException(StatusCodes.BAD_REQUEST, { message: `At most ${MAX_IMPORT_ROWS} rows per import` })
    }

    const cleanedData: InsertMemberType[] = []
    const errors: ImportRowError[] = []
    const recordsNeedingNumbers: number[] = [] // Track indices that need membership numbers

    // Phase 1: Validate and clean data
    for (let i = 0; i < data.length; i++) {
      const record = data[i]
      try {
        // Validate date fields are real calendar days before processing
        for (const field of ['birthDate', 'applicationSignatureDate', 'membershipStartDate', 'membershipEndDate'] as const) {
          if (!isValidDateFormat(record[field])) throw new Error(`${field} is not a valid date (expected YYYY-MM-DD)`)
        }
        const emails: Partial<Record<'emailPrivate' | 'emailUniversity', string | null>> = {}
        for (const field of ['emailPrivate', 'emailUniversity'] as const) {
          const raw = record[field]
          if (raw === undefined || raw === null || raw.trim() === '') {
            emails[field] = null
            continue
          }
          const parsed = ImportEmail.safeParse(raw)
          if (!parsed.success) throw new Error(`${field} is not a single valid email address`)
          emails[field] = parsed.data
        }

        // Apply data cleaning
        const cleaned: any = {
          ...clearBankDetailsForTransfer(record, record.paymentMethod),
          ...emails,
          // Phone numbers to +49… where that is unambiguous (common/phone)
          phoneLandline: cleanPhoneNumber(record.phoneLandline),
          phoneMobile: cleanPhoneNumber(record.phoneMobile),
          // Ensure dates are null if empty
          birthDate: record.birthDate ? record.birthDate : null,
          applicationSignatureDate: record.applicationSignatureDate ? record.applicationSignatureDate : null,
        }

        // Track records that need membership numbers
        if (!cleaned.membershipNumber) {
          recordsNeedingNumbers.push(cleanedData.length)
        }

        cleanedData.push(cleaned)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        errors.push({ row: i + 1, message })
      }
    }

    if (cleanedData.length === 0) {
      // Row numbers only: the rows hold personal data
      logger.warn('All rows failed CSV import validation', { rows: errors.map((e) => e.row) })
      throw new ImportRowsRejected(data.length, errors)
    }

    // Phase 2: Generate missing membership numbers (once, not in a loop to avoid race conditions)
    if (recordsNeedingNumbers.length > 0) {
      // Start above numbers already present in the CSV too, otherwise a file
      // mixing numbered and unnumbered rows collides and the insert fails
      const csvNumbers = cleanedData
        .map((m) => m.membershipNumber)
        .filter((m): m is string => typeof m === 'string' && /^\d+$/.test(m))
        .map((m) => parseInt(m, 10))
      let nextNumber = String(Math.max(Number(await generateMembershipNumber()), ...csvNumbers.map((n) => n + 1)))
      for (const idx of recordsNeedingNumbers) {
        cleanedData[idx].membershipNumber = nextNumber
        nextNumber = String(Number(nextNumber) + 1)
      }
    }

    // Phase 3: Insert cleaned data - bank details encrypted like everywhere else
    const result = await db
      .insert(members)
      .values(cleanedData.map((row) => withEncryptedBankDetails(row as Record<string, unknown>)) as typeof cleanedData)
      .returning()

    logger.info('Members imported from CSV', { 
      imported: result.length, 
      failed: errors.length,
      total: data.length
    })

    if (errors.length > 0) {
      logger.warn('Some rows failed during CSV import', { rows: errors.map((e) => e.row) })
    }

    return { created: result.map(toMaskedMember), errors }
  } catch (err) {
    if (err instanceof HTTPException || err instanceof ImportRowsRejected) throw err
    logger.error('Failed to bulk create members from import', { err, count: data.length })
    throw new Error('CSV import failed', { cause: err })
  }
}

/**
 * Validate date format (YYYY-MM-DD)
 */
export function isValidDateFormat(dateStr: string | null | undefined): boolean {
  if (!dateStr) return true // null/empty is ok
  if (typeof dateStr !== 'string') return false
  
  const trimmed = dateStr.trim()
  if (!trimmed) return true // empty is ok
  
  // Check YYYY-MM-DD format
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return false
  }

  // A real calendar day: 2026-02-31 does not roll over to March
  const [year, month, day] = trimmed.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/**
 * Phone number from a CSV row: empty becomes null, German-style numbers
 * become +49…, anything that can't be converted safely is kept as it is
 * (the member form flags it later)
 */
function cleanPhoneNumber(phone: string | null | undefined): string | null {
  if (!phone || typeof phone !== 'string' || !phone.trim()) return null
  return normalisePhoneNumber(phone.trim())
}

/**
 * Update a member
 */
export async function updateMember(
  id: number,
  data: UpdateMemberType,
  options: { syncLdapMail?: boolean } = {}
): Promise<MemberWithMaskedBank> {
  const syncLdapMail = options.syncLdapMail ?? true
  let client
  try {
    const existing = await db
      .select()
      .from(members)
      .where(eq(members.id, id))
      .limit(1)

    if (existing.length === 0) {
      throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Member not found' })
    }

    const currentMember = existing[0]
    const mergedMember = { ...currentMember, ...data }

    if (currentMember.ldapUid) {
      const ldapUpdate: Partial<LdapUserUpdate> = {}

      if ('firstName' in data && mergedMember.firstName) {
        ldapUpdate.givenName = mergedMember.firstName
      }

      if ('lastName' in data && mergedMember.lastName) {
        ldapUpdate.sn = mergedMember.lastName
      }

      if ('emailPrivate' in data || 'emailUniversity' in data) {
        const mail = mergedMember.emailUniversity || mergedMember.emailPrivate
        // The LDAP mail is the recovery address of the account: only the board writes it
        if (mail && syncLdapMail) {
          ldapUpdate.mail = mail
        } else if (mail) {
          logger.info('LDAP mail not synced: operator is not board', { id, ldapUid: currentMember.ldapUid })
        }
      }

      if ('phoneMobile' in data || 'phoneLandline' in data) {
        const phone = mergedMember.phoneMobile || mergedMember.phoneLandline || ''
        ldapUpdate.mobile = phone
      }

      if (Object.keys(ldapUpdate).length > 0) {
        client = await getLdapClient()
        try {
          await ldapUserService.updateLdapUser(client, currentMember.ldapUid, ldapUpdate)
          logger.info('LDAP user synced from member update', {
            id,
            ldapUid: currentMember.ldapUid,
            fields: Object.keys(ldapUpdate),
          })
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          logger.warn('LDAP sync failed during member update', {
            id,
            ldapUid: currentMember.ldapUid,
            err: message,
          })
          throw new HTTPException(StatusCodes.BAD_REQUEST, {
            message: 'LDAP update failed',
          })
        }
      }
    }

    // Switching to (or staying on) transfer drops whatever bank details are stored
    const changes = clearBankDetailsForTransfer(data, data.paymentMethod ?? currentMember.paymentMethod)
    // A changed link is stamped with the new entry (or cleared with the link)
    const relinked = 'ldapUid' in data && (data.ldapUid ?? null) !== currentMember.ldapUid
    const entryStamp = relinked
      ? { ldapEntryUuid: data.ldapUid ? await entryUuidOf(data.ldapUid, client) : null }
      : {}

    const result = await db
      .update(members)
      .set({ ...withEncryptedBankDetails(changes), ...entryStamp, updatedAt: new Date() })
      .where(eq(members.id, id))
      .returning()

    if (result.length === 0) {
      throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Member not found' })
    }

    logger.info('Member updated', { id, data })
    return toMaskedMember(result[0])
  } catch (err) {
    logger.error('Failed to update member', { err, id, data })
    if (err instanceof HTTPException) {
      throw err
    }
    throw new Error('Failed to update member', { cause: err })
  } finally {
    await safeUnbind(client)
  }
}

/**
 * Delete a member (soft delete by setting membershipEndDate)
 */
export async function terminateMembership(
  id: number,
  endDate: string,
  terminatedBy?: string
): Promise<MemberWithMaskedBank> {
  try {
    const result = await db
      .update(members)
      .set({ membershipEndDate: endDate, terminatedBy, updatedAt: new Date() })
      .where(eq(members.id, id))
      .returning()

    if (result.length === 0) {
      throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Member not found' })
    }

    logger.info('Membership terminated', { id, endDate })
    return toMaskedMember(result[0])
  } catch (err) {
    logger.error('Failed to terminate membership', { err, id, endDate })
    if (err instanceof HTTPException) throw err
    throw new Error('Failed to terminate membership', { cause: err })
  }
}

/**
 * Terminate several memberships at once. Members that are already
 * terminated (or don't exist) are left untouched and reported as skipped,
 * so a bulk action can never overwrite an existing end date.
 */
export async function bulkTerminateMemberships(
  ids: number[],
  endDate: string,
  terminatedBy?: string
): Promise<{ terminated: MemberWithMaskedBank[]; skippedIds: number[] }> {
  try {
    const terminated = await db
      .update(members)
      .set({ membershipEndDate: endDate, terminatedBy, updatedAt: new Date() })
      .where(and(inArray(members.id, ids), isNull(members.membershipEndDate)))
      .returning()

    const terminatedIds = new Set(terminated.map((m) => m.id))
    const skippedIds = ids.filter((id) => !terminatedIds.has(id))

    logger.info('Memberships terminated in bulk', { count: terminated.length, skipped: skippedIds.length, endDate })
    return { terminated: terminated.map(toMaskedMember), skippedIds }
  } catch (err) {
    logger.error('Failed to bulk terminate memberships', { err, count: ids.length, endDate })
    throw new Error('Failed to bulk terminate memberships', { cause: err })
  }
}

/**
 * Hard delete a member: the LDAP user, the authentik user (opt-in, best
 * effort), the accepted application(s) with signature and IBAN, and closed
 * dunning cases go with it.
 *
 * 409 while a dunning case is open: the claim must not vanish with the member.
 * The FK dunning_cases.member_id is RESTRICT as the safety net behind this
 * check (a case opened between check and delete, or any other delete path).
 */
export async function deleteMember(id: number): Promise<void> {
  let client
  try {
    const existing = await db.select().from(members).where(eq(members.id, id)).limit(1)

    if (existing.length === 0) {
      throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Member not found' })
    }

    const member = existing[0]

    const open = await db
      .select({ id: dunningCases.id })
      .from(dunningCases)
      .where(and(eq(dunningCases.memberId, id), eq(dunningCases.status, 'open')))
      .limit(1)
    if (open.length > 0) {
      throw new HTTPException(StatusCodes.CONFLICT, {
        message: 'Member has an open dunning case, close it before deleting the member',
      })
    }

    if (member.ldapUid) {
      client = await getLdapClient()
      if (await ldapUserService.getLdapUserByUid(client, member.ldapUid)) {
        await ldapUserService.deleteLdapUserOnly(client, member.ldapUid)
      } else {
        logger.warn('LDAP user of the member no longer exists, deleting the member only', { id })
      }
    }

    let deleted: number
    try {
      deleted = await db.transaction(async (tx) => {
        // Closed cases are history of this member; open ones are refused by the FK
        await tx.delete(dunningCases).where(and(eq(dunningCases.memberId, id), ne(dunningCases.status, 'open')))
        // The accepted application(s): signature, IBAN and address would otherwise outlive the member
        await tx.delete(membershipApplications).where(eq(membershipApplications.memberId, id))
        const result = await tx.delete(members).where(eq(members.id, id)).returning({ id: members.id })
        return result.length
      })
    } catch (err) {
      if (['23001', '23503'].includes(pgErrorCode(err) ?? '')) {
        // restrict_violation (RESTRICT) or foreign_key_violation (NO ACTION)
        throw new HTTPException(StatusCodes.CONFLICT, {
          message: 'Member has an open dunning case, close it before deleting the member',
        })
      }
      throw err
    }

    if (deleted === 0) {
      throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Member not found' })
    }

    logger.info('Member deleted', { id, ldapUid: member.ldapUid || null })

    // Last and never fatal: the member is gone either way
    if (member.ldapUid) await deleteAuthentikUser(member.ldapUid)
  } catch (err) {
    logger.error('Failed to delete member', { err, id })
    if (err instanceof HTTPException) throw err
    throw new Error('Failed to delete member', { cause: err })
  } finally {
    await safeUnbind(client)
  }
}

/**
 * Get active members count
 */
export async function getActiveMembersCount(): Promise<number> {
  try {
    const result = await db
      .select({ count: sql<number>`count(*)` })
      .from(members)
      .where(activeMemberCondition())

    return Number(result[0].count)
  } catch (err) {
    logger.error('Failed to get active members count', { err })
    throw new Error('Failed to get active members count', { cause: err })
  }
}
/**
 * Generate a unique LDAP username from member name
 * Format: first letter of firstname + lastname (lowercase)
 * Examples: ahehl, ahehl1, ahehl2 if collisions exist
 */
function generateLdapUid(firstName: string, lastName: string): string {
  const normalizedFirstName = normalizeSpecialCharacters(firstName)
  const normalizedLastName = normalizeSpecialCharacters(lastName)
  const firstLetter = normalizedFirstName.charAt(0).toLowerCase()
  const lastNameLower = normalizedLastName.toLowerCase().replace(/[^a-z0-9]/g, '')
  const base = `${firstLetter}${lastNameLower}`.substring(0, 32)
  return base
}

/** * Add user to LDAP groups by adding memberUid attribute
 */
async function addUserToGroups(client: Client, uid: string, groupDns: string[]): Promise<void> {
  for (const groupDn of groupDns) {
    try {
      const change = new Change({
        operation: 'add',
        modification: new Attribute({
          type: 'memberUid',
          values: [uid],
        }),
      })
      await client.modify(groupDn, change)
      logger.info('Added user to group', { uid, groupDn })
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      // Don't fail user creation if group addition fails
      logger.warn('Failed to add user to group', { uid, groupDn, error })
    }
  }
}

/** * Create LDAP user for a new member
 */
async function createLdapUser(
  member: MemberIdentity,
  options: CreateLdapUserOptions = {}
): Promise<{ uid: string; password: string }> {
  let client
  const failSilently = options.failSilently !== false
  try {
    // Generate LDAP UID
    let uid = generateLdapUid(member.firstName, member.lastName)
    
    // Get LDAP client
    client = await getLdapClient()

    // Check if UID already exists
    const existingUser = await ldapUserService.getLdapUserByUid(client, uid)
    if (existingUser) {
      // Try with a suffix
      let counter = 1
      while (counter < 100) {
        const newUid = `${uid}${counter}`
        const check = await ldapUserService.getLdapUserByUid(client, newUid)
        if (!check) {
          uid = newUid
          break
        }
        counter++
      }
    }

    // Generate uidNumber based on current date (yyyymmdd format)
    // If that's taken, increment until finding available number
    const now = new Date()
    const year = now.getFullYear()
    const month = String(now.getMonth() + 1).padStart(2, '0')
    const day = String(now.getDate()).padStart(2, '0')
    const baseUidNumber = parseInt(`${year}${month}${day}`, 10)
    
    // Get all existing uidNumbers to check for collisions
    const allUsers = await ldapUserService.searchLdapUsers(client, { limit: 1000 })
    const existingUidNumbers = new Set(
      allUsers
        .map(u => parseInt(u.uidNumber || '0', 10))
        .filter(n => !isNaN(n))
    )
    
    // Find next available uidNumber by incrementing if needed
    let newUidNumber = baseUidNumber
    while (existingUidNumbers.has(newUidNumber)) {
      newUidNumber++
    }

    // Generate temporary password
    const tempPassword = randomPassword()

    // Create user in LDAP
    const cn = `${member.firstName} ${member.lastName}`
    const gecos = normalizeSpecialCharacters(cn).replace(/[^A-Za-z0-9 ._-]/g, '')
    const dn = `uid=${uid},${ldapConfig.peopleOu},${ldapConfig.baseDn}`
    
    const userEntry = {
      cn,
      uid,
      givenName: member.firstName,
      sn: member.lastName,
      gecos,
      mail: member.emailUniversity || member.emailPrivate || `${uid}@example.com`,
      uidNumber: String(newUidNumber),
      gidNumber: '500', // members group
      homeDirectory: `/home/users/${uid}`,
      loginShell: '/bin/false',
      objectClass: ['inetOrgPerson', 'posixAccount', 'top'],
      userPassword: ldapUserService.hashPassword(tempPassword),
    }

    await client.add(dn, userEntry)
    
    // Add user to default groups if configured
    if (ldapConfig.defaultGroups.length > 0) {
      await addUserToGroups(client, uid, ldapConfig.defaultGroups)
    }
    
    logger.info('LDAP user created', { uid, memberId: member.id, groups: ldapConfig.defaultGroups })
    
    return { uid, password: tempPassword }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    logger.warn('Failed to create LDAP user', { err: error, memberId: member.id })
    if (!failSilently) {
      throw new Error('Failed to create LDAP user', { cause: err })
    }
    // Don't throw - allow member creation even if LDAP fails
    return { uid: '', password: '' }
  } finally {
    await safeUnbind(client)
  }
}

/**
 * Create and link an LDAP user for an existing member
 */
export async function createAndLinkLdapUserForMember(memberId: number, operatorUid = 'system'): Promise<{ uid: string; password: string }> {
  const member = await getMemberById(memberId)

  if (!member) {
    throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Member not found' })
  }

  if (member.ldapUid) {
    throw new Error('Member already has an LDAP user')
  }

  const result = await createLdapUser(member, { failSilently: false })

  if (!result.uid) {
    throw new Error('Failed to create LDAP user')
  }

  await linkLdapUser(memberId, result.uid)

  const { logLdapUserCreated } = useAuditLog()
  logLdapUserCreated(result.uid, operatorUid)

  return result
}

/**
 * Link fields to a member
 */
async function linkMemberFields(memberId: number, fieldIds: number[]): Promise<void> {
  try {
    if (fieldIds.length === 0) {
      return
    }

    // Delete existing links
    await db.delete(memberFields).where(eq(memberFields.memberId, memberId))

    // Insert new links
    const links = fieldIds.map(fieldId => ({
      memberId,
      fieldId,
    }))

    await db.insert(memberFields).values(links)

    logger.info('Member fields linked', { memberId, count: fieldIds.length })
  } catch (err) {
    logger.error('Failed to link member fields', { err, memberId, fieldIds })
    throw new Error('Failed to link member fields', { cause: err })
  }
}

/**
 * Link LDAP user to existing member
 */
/** The uid already belongs to another member record */
export class LdapUidTakenError extends Error {
  constructor() {
    super('This LDAP user is already linked to another member')
  }
}

export async function linkLdapUser(memberId: number, ldapUid: string): Promise<MemberWithMaskedBank> {
  try {
    const taken = await db
      .select({ id: members.id })
      .from(members)
      .where(and(eq(members.ldapUid, ldapUid), ne(members.id, memberId)))
      .limit(1)
    if (taken.length > 0) throw new LdapUidTakenError()

    let result
    try {
      result = await db
        .update(members)
        .set({ ldapUid, ldapEntryUuid: await entryUuidOf(ldapUid), updatedAt: new Date() })
        .where(eq(members.id, memberId))
        .returning()
    } catch (err) {
      // Lost a race against another link: the unique index decides
      if (isUniqueViolation(err)) throw new LdapUidTakenError()
      throw err
    }

    if (result.length === 0) {
      throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Member not found' })
    }

    logger.info('LDAP user linked to member', { memberId, ldapUid })
    return toMaskedMember(result[0])
  } catch (err) {
    logger.error('Failed to link LDAP user', { err, memberId, ldapUid })
    if (err instanceof HTTPException || err instanceof LdapUidTakenError) throw err
    throw new Error('Failed to link LDAP user', { cause: err })
  }
}

/**
 * Unlink LDAP user from member
 */
export async function unlinkLdapUser(memberId: number): Promise<MemberWithMaskedBank> {
  try {
    const result = await db
      .update(members)
      .set({ ldapUid: null, ldapEntryUuid: null, updatedAt: new Date() })
      .where(eq(members.id, memberId))
      .returning()

    if (result.length === 0) {
      throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Member not found' })
    }

    logger.info('LDAP user unlinked from member', { memberId })
    return toMaskedMember(result[0])
  } catch (err) {
    logger.error('Failed to unlink LDAP user', { err, memberId })
    if (err instanceof HTTPException) throw err
    throw new Error('Failed to unlink LDAP user', { cause: err })
  }
}