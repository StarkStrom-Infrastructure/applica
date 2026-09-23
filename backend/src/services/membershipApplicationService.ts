import { db } from '../db/index'
import { membershipApplications, membershipApplicationFields, courses, fields } from '../db/schema'
import { and, eq, gt, sql, desc, inArray } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { logger } from '../common/logger'
import { encrypt, decryptSafe, maskIban, generateToken, hashToken } from '../common/crypto'
import { createMember } from './memberService'
import {
  DECLARATIONS,
  DECLARATIONS_VERSION,
  DECLARATION_ORDER,
  PRIVACY_NOTE,
  type DeclarationKey,
} from '../common/declarations'
import type { MemberWithMaskedBank } from './memberService'
import type {
  InsertMembershipApplicationType,
  RawMembershipApplication,
} from '../models/membershipApplication'

// How long a confirmation link stays valid
const CONFIRMATION_VALID_DAYS = 7

/**
 * Only the network part of the address is kept: enough to spot a flood of
 * applications from one source, not enough to identify a person.
 */
export function anonymizeIp(ip: string | undefined): string | null {
  if (!ip) {
    return null
  }

  const first = ip.split(',')[0]?.trim() ?? ''
  if (first.includes(':')) {
    // IPv6: keep the first four groups (/64)
    return first.split(':').slice(0, 4).join(':') + '::'
  }

  const octets = first.split('.')
  if (octets.length !== 4) {
    return null
  }

  return `${octets[0]}.${octets[1]}.${octets[2]}.0`
}

/**
 * Creates an application in status `unconfirmed` and returns the plaintext
 * confirmation token - it is only ever sent by mail, the database keeps a
 * hash.
 */
export async function createApplication(
  data: InsertMembershipApplicationType,
  submittedIp?: string
): Promise<{ application: RawMembershipApplication; token: string }> {
  const { fields: fieldIds, iban, bic, website, captchaToken, consentStatutes, consentSepa, consentNda, consentPrivacy, ...rest } = data

  if (website) {
    // The honeypot is invisible in the form; only bots fill it in
    logger.warn('Membership application rejected: honeypot filled', { ip: anonymizeIp(submittedIp) })
    throw new HTTPException(StatusCodes.BAD_REQUEST, { message: 'Invalid submission' })
  }

  const token = generateToken()
  const now = new Date()
  const expires = new Date(now.getTime() + CONFIRMATION_VALID_DAYS * 24 * 60 * 60 * 1000)

  try {
    const result = await db
      .insert(membershipApplications)
      .values({
        ...rest,
        phoneLandline: rest.phoneLandline || null,
        emailUniversity: rest.emailUniversity || null,
        emergencyContactPhone: rest.emergencyContactPhone || null,
        ibanEncrypted: encrypt(iban),
        bicEncrypted: encrypt(bic),
        signedAt: now.toISOString().slice(0, 10),
        consentStatutesAt: consentStatutes ? now : null,
        consentSepaAt: consentSepa ? now : null,
        consentNdaAt: consentNda ? now : null,
        consentPrivacyAt: consentPrivacy ? now : null,
        // Which wording was accepted - see common/declarations.ts
        declarationsVersion: DECLARATIONS_VERSION,
        status: 'unconfirmed',
        confirmationTokenHash: hashToken(token),
        confirmationExpiresAt: expires,
        submittedIp: anonymizeIp(submittedIp),
      })
      .returning()

    const application = result[0]

    if (fieldIds && fieldIds.length > 0) {
      await db.insert(membershipApplicationFields).values(
        fieldIds.map((fieldId) => ({ applicationId: application.id, fieldId }))
      )
    }

    logger.info('Membership application created', { id: application.id, status: application.status })
    return { application, token }
  } catch (err) {
    logger.error('Failed to create membership application', { err: String(err) })
    throw new Error('Failed to create membership application', { cause: err })
  }
}

/**
 * Confirms an application by its token. Returns null for an unknown, expired
 * or already used token, so the route can answer the same way in every case.
 */
export async function confirmApplication(token: string): Promise<RawMembershipApplication | null> {
  try {
    const result = await db
      .update(membershipApplications)
      .set({ status: 'pending', confirmedAt: new Date(), confirmationTokenHash: null, updatedAt: new Date() })
      .where(
        and(
          eq(membershipApplications.confirmationTokenHash, hashToken(token)),
          eq(membershipApplications.status, 'unconfirmed'),
          gt(membershipApplications.confirmationExpiresAt, new Date())
        )
      )
      .returning()

    if (result.length === 0) {
      logger.warn('Membership application confirmation failed: unknown or expired token')
      return null
    }

    logger.info('Membership application confirmed', { id: result[0].id })
    return result[0]
  } catch (err) {
    logger.error('Failed to confirm membership application', { err: String(err) })
    throw new Error('Failed to confirm membership application', { cause: err })
  }
}

/**
 * Guard against duplicates and floods: how many applications this address
 * has open already.
 */
export async function countOpenApplicationsForEmail(email: string): Promise<number> {
  const result = await db
    .select({ count: sql<number>`count(*)` })
    .from(membershipApplications)
    .where(
      and(
        eq(membershipApplications.emailPrivate, email),
        sql`${membershipApplications.status} in ('unconfirmed', 'pending')`
      )
    )

  return Number(result[0].count)
}

/**
 * Reference data the public form needs: courses of study, fields of interest
 * and the declarations in their exact wording. Public, so it returns nothing
 * but id and name for the first two.
 *
 * The declarations come from here rather than from the frontend's own
 * translations on purpose: the form shows the same text the application PDF
 * later prints, from one source.
 */
export async function getFormMetadata(): Promise<{
  courses: Array<{ id: number; name: string }>
  fields: Array<{ id: number; name: string }>
  declarations: {
    version: string
    privacyNote: string
    items: Array<{ key: DeclarationKey; title: string; body: string; confirmation: string }>
  }
}> {
  const [courseRows, fieldRows] = await Promise.all([
    db.select({ id: courses.id, name: courses.name }).from(courses).orderBy(courses.name),
    db.select({ id: fields.id, name: fields.name }).from(fields).orderBy(fields.name),
  ])

  return {
    courses: courseRows,
    fields: fieldRows,
    declarations: {
      version: DECLARATIONS_VERSION,
      privacyNote: PRIVACY_NOTE,
      items: DECLARATION_ORDER.map((key) => ({
        key,
        title: DECLARATIONS[key].title,
        body: DECLARATIONS[key].body,
        confirmation: DECLARATIONS[key].confirmation,
      })),
    },
  }
}

/** An application as the portal shows it - the IBAN only masked */
export type ApplicationListItem = Omit<RawMembershipApplication, 'ibanEncrypted' | 'bicEncrypted' | 'confirmationTokenHash' | 'signaturePng'> & {
  ibanMasked: string | null
}

/** The detail view additionally has the readable bank details and signature */
export type ApplicationDetail = ApplicationListItem & {
  iban: string | null
  bic: string | null
  signaturePng: string | null
  fieldIds: number[]
}

function toListItem(row: RawMembershipApplication): ApplicationListItem {
  // Dropped on purpose: encrypted values, the token hash and the signature
  // never belong in a list
  const { ibanEncrypted, bicEncrypted, confirmationTokenHash, signaturePng, ...rest } = row
  return { ...rest, ibanMasked: maskIban(decryptSafe(ibanEncrypted)) }
}

/**
 * All applications for the portal. Unconfirmed ones are included but marked
 * as such - the board should see that someone started an application.
 */
export async function listApplications(status?: RawMembershipApplication['status']): Promise<ApplicationListItem[]> {
  const rows = await db
    .select()
    .from(membershipApplications)
    .where(status ? eq(membershipApplications.status, status) : undefined)
    .orderBy(desc(membershipApplications.createdAt))

  return rows.map(toListItem)
}

export async function countPendingApplications(): Promise<number> {
  const result = await db
    .select({ count: sql<number>`count(*)` })
    .from(membershipApplications)
    .where(eq(membershipApplications.status, 'pending'))

  return Number(result[0].count)
}

export async function getApplicationById(id: number): Promise<ApplicationDetail | null> {
  const rows = await db.select().from(membershipApplications).where(eq(membershipApplications.id, id)).limit(1)

  if (rows.length === 0) {
    return null
  }

  const row = rows[0]
  const fieldRows = await db
    .select({ fieldId: membershipApplicationFields.fieldId })
    .from(membershipApplicationFields)
    .where(eq(membershipApplicationFields.applicationId, id))

  return {
    ...toListItem(row),
    iban: decryptSafe(row.ibanEncrypted),
    bic: decryptSafe(row.bicEncrypted),
    signaturePng: row.signaturePng,
    fieldIds: fieldRows.map((f) => f.fieldId),
  }
}

/**
 * Turns a confirmed application into a member: same path as creating one by
 * hand, so the LDAP account and the welcome mail work exactly as before.
 * The application keeps the signature and the consents as evidence.
 */
export async function acceptApplication(
  id: number,
  membershipStartDate: string,
  reviewedBy: string,
  locale: 'en' | 'de' = 'de'
): Promise<MemberWithMaskedBank> {
  const application = await getApplicationById(id)

  if (!application) {
    throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Application not found' })
  }

  if (application.status !== 'pending') {
    throw new HTTPException(StatusCodes.CONFLICT, {
      message: `Application is ${application.status}, only a pending one can be accepted`,
    })
  }

  const member = await createMember(
    {
      firstName: application.firstName,
      lastName: application.lastName,
      birthDate: application.birthDate,
      faculty: application.faculty,
      studentId: application.studentId,
      street: application.street,
      houseNumber: application.houseNumber,
      postalCode: application.postalCode,
      city: application.city,
      phoneLandline: application.phoneLandline,
      phoneMobile: application.phoneMobile,
      emailUniversity: application.emailUniversity,
      emailPrivate: application.emailPrivate,
      emergencyContactName: application.emergencyContactName,
      emergencyContactPhone: application.emergencyContactPhone,
      membershipType: 'regular',
      isHonoraryMember: false,
      membershipStartDate,
      applicationSignaturePlace: application.signedPlace,
      applicationSignatureDate: application.signedAt,
      accountHolder: application.accountHolder,
      iban: application.iban,
      bic: application.bic,
      courseId: application.courseId ?? undefined,
      degree: application.degree,
      semester: application.semester ?? undefined,
      fields: application.fieldIds,
    },
    locale
  )

  await db
    .update(membershipApplications)
    .set({
      status: 'accepted',
      memberId: member.id,
      reviewedBy,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(membershipApplications.id, id))

  logger.info('Membership application accepted', { id, memberId: member.id, reviewedBy })
  return member
}

export async function rejectApplication(
  id: number,
  reason: string,
  reviewedBy: string
): Promise<RawMembershipApplication> {
  const result = await db
    .update(membershipApplications)
    .set({
      status: 'rejected',
      rejectionReason: reason,
      reviewedBy,
      reviewedAt: new Date(),
      confirmationTokenHash: null,
      updatedAt: new Date(),
    })
    .where(and(eq(membershipApplications.id, id), inArray(membershipApplications.status, ['pending', 'unconfirmed'])))
    .returning()

  if (result.length === 0) {
    throw new HTTPException(StatusCodes.CONFLICT, {
      message: 'Only a pending or unconfirmed application can be rejected',
    })
  }

  logger.info('Membership application rejected', { id, reviewedBy })
  return result[0]
}

export async function deleteApplication(id: number): Promise<void> {
  const result = await db
    .delete(membershipApplications)
    .where(eq(membershipApplications.id, id))
    .returning({ id: membershipApplications.id })

  if (result.length === 0) {
    throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Application not found' })
  }

  logger.info('Membership application deleted', { id })
}
