// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { db } from '../db/index'
import { berlinDay } from './sepaMandate'
import { membershipApplications, membershipApplicationFields, courses, fields } from '../db/schema'
import { and, eq, gt, sql, desc, inArray } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { logger } from '../common/logger'
import { encrypt, decryptSafe, maskIban, generateToken, hashToken } from '../common/crypto'
import { createMember } from './memberService'
import { OPTIONAL_DECLARATIONS, currentLegalTexts, type DeclarationKey } from '../common/declarations'
import type { MemberWithMaskedBank } from './memberService'
import type {
  InsertMembershipApplicationType,
  RawMembershipApplication,
} from '../models/membershipApplication'

// How long a confirmation link stays valid
export const CONFIRMATION_VALID_DAYS = 7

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
  const { fields: fieldIds, iban, bic, website, captchaToken, consentStatutes, consentSepa, consentNda, consentPrivacy, consentPublication, ...rest } = data

  if (website) {
    // The honeypot is invisible in the form; only bots fill it in
    logger.warn('Membership application rejected: honeypot filled', { ip: anonymizeIp(submittedIp) })
    throw new HTTPException(StatusCodes.BAD_REQUEST, { message: 'Invalid submission' })
  }

  const token = generateToken()
  const now = new Date()
  const expires = new Date(now.getTime() + CONFIRMATION_VALID_DAYS * 24 * 60 * 60 * 1000)

  try {
    // One transaction: a failing field link must not leave an application nobody got a link for
    const application = await db.transaction(async (tx) => {
      const result = await tx
        .insert(membershipApplications)
        .values({
          ...rest,
          courseOther: (!rest.courseId && rest.courseOther) || null,
          phoneLandline: rest.phoneLandline || null,
          emailUniversity: rest.emailUniversity || null,
          emergencyContactName: rest.emergencyContactName || null,
          emergencyContactPhone: rest.emergencyContactPhone || null,
          ibanEncrypted: encrypt(iban),
          bicEncrypted: encrypt(bic),
          signedAt: berlinDay(now),
          consentStatutesAt: consentStatutes ? now : null,
          consentSepaAt: consentSepa ? now : null,
          consentNdaAt: consentNda ? now : null,
          consentPrivacyAt: consentPrivacy ? now : null,
          consentPublicationAt: consentPublication ? now : null,
          // Which wording was accepted - see common/declarations.ts
          declarationsVersion: currentLegalTexts().version,
          status: 'unconfirmed',
          confirmationTokenHash: hashToken(token),
          confirmationExpiresAt: expires,
          submittedIp: anonymizeIp(submittedIp),
        })
        .returning()

      const created = result[0]

      if (fieldIds && fieldIds.length > 0) {
        await tx.insert(membershipApplicationFields).values(
          fieldIds.map((fieldId) => ({ applicationId: created.id, fieldId }))
        )
      }
      return created
    })

    logger.info('Membership application created', { id: application.id, status: application.status })
    return { application, token }
  } catch (err) {
    logger.error('Failed to create membership application', { err: String(err) })
    throw new Error('Failed to create membership application', { cause: err })
  }
}

/**
 * Issue a new confirmation link for an application that is still
 * unconfirmed (mail lost, link expired). The old token stops working: only
 * the hash of the new one is kept. The UPDATE is guarded by the status, so
 * an application confirmed in the meantime is not touched.
 */
export async function renewConfirmation(
  id: number
): Promise<{ application: RawMembershipApplication; token: string }> {
  const token = generateToken()
  const expires = new Date(Date.now() + CONFIRMATION_VALID_DAYS * 24 * 60 * 60 * 1000)

  const result = await db
    .update(membershipApplications)
    .set({ confirmationTokenHash: hashToken(token), confirmationExpiresAt: expires, updatedAt: new Date() })
    .where(and(eq(membershipApplications.id, id), eq(membershipApplications.status, 'unconfirmed')))
    .returning()

  if (result.length === 0) {
    const existing = await db
      .select({ id: membershipApplications.id })
      .from(membershipApplications)
      .where(eq(membershipApplications.id, id))
      .limit(1)
    if (existing.length === 0) {
      throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Application not found' })
    }
    throw new HTTPException(StatusCodes.CONFLICT, {
      message: 'Only an unconfirmed application can get a new confirmation mail',
    })
  }

  logger.info('Membership application confirmation renewed', { id })
  return { application: result[0], token }
}

// How long a used confirmation link still answers "already confirmed". The
// token hash stays on the application after confirming, so a second click -
// or a mail scanner that got there first - shows success instead of an error.
export const CONFIRMED_LINK_DAYS = 30

/**
 * What a confirmation link stands for:
 * - `unconfirmed`: valid and not used yet, confirming it would succeed
 * - `confirmed`: already used, within CONFIRMED_LINK_DAYS of confirming
 * - `invalid`: unknown, expired, rejected, or confirmed too long ago
 */
export type ConfirmationState = 'unconfirmed' | 'confirmed' | 'invalid'

/**
 * The state of the application a token belongs to, from the row alone
 * (undefined = no application has this token). Kept free of the database
 * so the rules can be tested on their own.
 */
export function confirmationStateOf(
  row: Pick<RawMembershipApplication, 'status' | 'confirmationExpiresAt' | 'confirmedAt'> | undefined,
  now: Date = new Date()
): ConfirmationState {
  if (!row) {
    return 'invalid'
  }

  if (row.status === 'unconfirmed') {
    return row.confirmationExpiresAt && row.confirmationExpiresAt > now ? 'unconfirmed' : 'invalid'
  }

  // A rejected application has lost its token already; an accepted one was
  // confirmed on the way there
  if ((row.status === 'pending' || row.status === 'accepted') && row.confirmedAt) {
    const until = new Date(row.confirmedAt.getTime() + CONFIRMED_LINK_DAYS * 24 * 60 * 60 * 1000)
    return until > now ? 'confirmed' : 'invalid'
  }

  return 'invalid'
}

/**
 * Looks up what a token stands for, without changing anything. Safe for
 * link scanners and prefetching: the confirmation page asks this first.
 */
export async function getConfirmationState(token: string): Promise<ConfirmationState> {
  const rows = await db
    .select({
      status: membershipApplications.status,
      confirmationExpiresAt: membershipApplications.confirmationExpiresAt,
      confirmedAt: membershipApplications.confirmedAt,
    })
    .from(membershipApplications)
    .where(eq(membershipApplications.confirmationTokenHash, hashToken(token)))
    .limit(1)

  return confirmationStateOf(rows[0])
}

export type ConfirmationResult =
  | { state: 'confirmed'; application: RawMembershipApplication }
  | { state: 'already-confirmed' }
  | { state: 'invalid' }

/**
 * Confirms an application by its token. Idempotent: a token that was
 * already used answers `already-confirmed` (for CONFIRMED_LINK_DAYS), so a
 * second click is not an error. Only the first call returns the
 * application, so the board is notified once.
 */
export async function confirmApplication(token: string): Promise<ConfirmationResult> {
  try {
    // The token hash stays, so the link can still say "already confirmed"
    const result = await db
      .update(membershipApplications)
      .set({ status: 'pending', confirmedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(membershipApplications.confirmationTokenHash, hashToken(token)),
          eq(membershipApplications.status, 'unconfirmed'),
          gt(membershipApplications.confirmationExpiresAt, new Date())
        )
      )
      .returning()

    if (result.length > 0) {
      logger.info('Membership application confirmed', { id: result[0].id })
      return { state: 'confirmed', application: result[0] }
    }

    if ((await getConfirmationState(token)) === 'confirmed') {
      logger.info('Membership application confirmation link opened again: already confirmed')
      return { state: 'already-confirmed' }
    }

    logger.warn('Membership application confirmation failed: unknown or expired token')
    return { state: 'invalid' }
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
        sql`lower(${membershipApplications.emailPrivate}) = ${email.trim().toLowerCase()}`,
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
  courses: Array<{ id: number; name: string; university: string | null }>
  fields: Array<{ id: number; name: string }>
  declarations: {
    version: string
    privacyNote: string
    items: Array<{ key: DeclarationKey; title: string; body: string; confirmation: string; optional: boolean }>
  }
}> {
  const [courseRows, fieldRows] = await Promise.all([
    db
      .select({ id: courses.id, name: courses.name, university: courses.university })
      .from(courses)
      .where(eq(courses.active, true))
      .orderBy(courses.university, courses.name),
    db.select({ id: fields.id, name: fields.name }).from(fields).orderBy(fields.name),
  ])

  const texts = currentLegalTexts()
  return {
    courses: courseRows,
    fields: fieldRows,
    declarations: {
      version: texts.version,
      privacyNote: texts.privacyNote,
      items: texts.order.map((key) => ({
        key,
        title: texts.items[key].title,
        body: texts.items[key].body,
        confirmation: texts.items[key].confirmation,
        optional: OPTIONAL_DECLARATIONS.includes(key),
      })),
    },
  }
}

/** An application as the portal shows it - the IBAN only masked */
export type ApplicationListItem = Omit<RawMembershipApplication, 'ibanEncrypted' | 'bicEncrypted' | 'confirmationTokenHash' | 'signaturePng'> & {
  ibanMasked: string | null
}

/** The detail view additionally has the readable bank details and signature (board only, see the route) */
export type ApplicationDetail = ApplicationListItem & {
  iban: string | null
  bic: string | null
  signaturePng: string | null
  fieldIds: number[]
}

/**
 * The detail view for a field leader: IBAN masked, BIC cut short, no
 * signature. Only the board gets getApplicationById() as is.
 */
export function maskApplicationDetail(detail: ApplicationDetail): ApplicationDetail {
  return {
    ...detail,
    iban: null,
    bic: detail.bic ? `${detail.bic.slice(0, 4)}${'*'.repeat(Math.max(detail.bic.length - 4, 0))}` : null,
    signaturePng: null,
  }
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

  // Claim first: only one of two concurrent accepts gets the row
  const claimed = await db
    .update(membershipApplications)
    .set({ status: 'accepted', reviewedBy, reviewedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(membershipApplications.id, id), eq(membershipApplications.status, 'pending')))
    .returning({ id: membershipApplications.id })

  if (claimed.length === 0) {
    throw new HTTPException(StatusCodes.CONFLICT, {
      message: 'Application is no longer pending, only a pending one can be accepted',
    })
  }

  let member: MemberWithMaskedBank
  try {
    member = await createMember(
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
      // Carried over so the member record shows what the applicant allowed
      publicationConsentAt: application.consentPublicationAt,
      publicationConsentVersion: application.consentPublicationAt ? application.declarationsVersion : null,
      membershipType: 'regular',
      isHonoraryMember: false,
      membershipStartDate,
      applicationSignaturePlace: application.signedPlace,
      applicationSignatureDate: application.signedAt,
      // The application form always carries a SEPA mandate
      paymentMethod: 'direct_debit',
      accountHolder: application.accountHolder,
      iban: application.iban,
      bic: application.bic,
      courseId: application.courseId ?? undefined,
      courseOther: application.courseOther,
      degree: application.degree,
      semester: application.semester ?? undefined,
      fields: application.fieldIds,
    },
    locale,
    // The online signature is the mandate signature (consent day, else signing day)
    { signedOn: (application.consentSepaAt ? berlinDay(application.consentSepaAt) : null) ?? application.signedAt, source: 'application' }
    )
  } catch (err) {
    // Hand the application back so it can be accepted again
    await db
      .update(membershipApplications)
      .set({ status: 'pending', reviewedBy: null, reviewedAt: null, updatedAt: new Date() })
      .where(and(eq(membershipApplications.id, id), eq(membershipApplications.status, 'accepted')))
      .catch((revertErr: unknown) => logger.error('Failed to revert application status', { id, err: revertErr }))
    throw err
  }

  await db
    .update(membershipApplications)
    .set({ memberId: member.id, updatedAt: new Date() })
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
