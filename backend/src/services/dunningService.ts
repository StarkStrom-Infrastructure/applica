import { and, desc, eq } from 'drizzle-orm'
import { sql } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { db } from '../db/index'
import { dunningCases, members } from '../db/schema'
import { logger } from '../common/logger'
import { getEnv } from '../common/util'
import type { DunningClaim, DunningNoticeOptions, DunningSkipReason } from '../models/dunning'
import { useAuditLog } from './auditLog'
import { composeDunningEmail, generateDunningPdf, type DunningLetter } from './dunningLetter'
import { sendMail, type MailContent } from './emailService'

/** Arbitrary constant: the lock namespace for "one claim per member at a time" */
const LOCK_NAMESPACE = 7401

type Member = typeof members.$inferSelect
type DunningCase = typeof dunningCases.$inferSelect
export type Signer = { uid: string; name: string }

class Skip extends Error {
  constructor(readonly reason: DunningSkipReason) {
    super(reason)
  }
}

/** Semester fee in cents; 0 is a valid value, only unset or invalid falls back */
export function semesterFeeFromEnv(raw: string | undefined = process.env['DUNNING_SEMESTER_FEE_CENTS']): number {
  if (raw === undefined || raw.trim() === '') return 1500
  const n = Number(raw)
  return Number.isInteger(n) && n >= 0 ? n : 1500
}

function dunningConfig(): { semesterFeeCents: number; bankDetails: string; footer: string } {
  const bankDetails = process.env['DUNNING_BANK_DETAILS']?.replace(/\\n/g, '\n').trim()
  if (!bankDetails) {
    throw new HTTPException(StatusCodes.SERVICE_UNAVAILABLE, {
      message: 'DUNNING_BANK_DETAILS is not configured',
    })
  }
  return {
    semesterFeeCents: semesterFeeFromEnv(),
    bankDetails,
    footer: (process.env['DUNNING_FOOTER'] || '').replace(/\\n/g, '\n').trim(),
  }
}

/** The calendar day in the club's time zone, as YYYY-MM-DD */
export const today = (now = new Date()): string =>
  now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })

function assertFutureDueDate(dueDate: string): void {
  if (dueDate <= today()) {
    throw new HTTPException(StatusCodes.BAD_REQUEST, { message: 'The due date must be in the future' })
  }
}

const recipientOf = (member: Member): string | null => member.emailPrivate || member.emailUniversity

const letterFor = (
  member: Member,
  fields: Omit<
    DunningLetter,
    | 'firstName' | 'lastName' | 'membershipNumber' | 'street' | 'houseNumber' | 'postalCode'
    | 'city' | 'membershipEndDate' | 'bankDetails' | 'footer' | 'issuedAt'
  >,
  issuedAt = new Date()
): DunningLetter => {
  const { bankDetails, footer } = dunningConfig()
  return {
    firstName: member.firstName,
    lastName: member.lastName,
    membershipNumber: member.membershipNumber,
    street: member.street,
    houseNumber: member.houseNumber,
    postalCode: member.postalCode,
    city: member.city,
    membershipEndDate: member.membershipEndDate,
    bankDetails,
    footer,
    issuedAt,
    ...fields,
  }
}

const firstNoticeLetter = (member: Member, claim: DunningClaim, signer: Signer): DunningLetter => {
  const { semesterFeeCents } = dunningConfig()
  return letterFor(member, {
    stage: 1,
    semesters: claim.semesters,
    semesterFeeCents,
    chargebackFeeCents: claim.chargebackFeeCents,
    amountCents: semesterFeeCents * claim.semesters.length + claim.chargebackFeeCents,
    dueDate: claim.dueDate,
    firstSentAt: null,
    previousDueDate: null,
    signerName: signer.name,
    signerPhone: claim.signerPhone || null,
    freeText: claim.freeText || null,
  })
}

const secondNoticeLetter = (
  member: Member,
  row: DunningCase,
  options: DunningNoticeOptions,
  signer: Signer
): DunningLetter =>
  letterFor(member, {
    stage: 2,
    semesters: row.semesters,
    semesterFeeCents: row.semesterFeeCents,
    chargebackFeeCents: row.chargebackFeeCents,
    amountCents: row.amountCents,
    dueDate: options.dueDate,
    firstSentAt: row.firstSentAt,
    previousDueDate: row.firstDueDate,
    signerName: signer.name,
    signerPhone: options.signerPhone || null,
    freeText: options.freeText || null,
  })

async function memberOrThrow(memberId: number): Promise<Member> {
  const [member] = await db.select().from(members).where(eq(members.id, memberId))
  if (!member) throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Member not found' })
  return member
}

async function caseOrThrow(id: number): Promise<DunningCase> {
  const [row] = await db.select().from(dunningCases).where(eq(dunningCases.id, id))
  if (!row) throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Dunning case not found' })
  return row
}

/**
 * Replies must reach the board, whichever address the mail is sent from.
 */
async function sendNotice(to: string, letter: DunningLetter, caseId: number): Promise<void> {
  const { subject, text, html }: MailContent = composeDunningEmail(letter)
  const pdf = await generateDunningPdf(letter)
  await sendMail(
    to,
    subject,
    text,
    html,
    { kind: 'dunning', caseId, stage: letter.stage },
    [{ filename: 'Mahnung.pdf', content: Buffer.from(pdf), contentType: 'application/pdf' }],
    {
      // Optional, as the mail server has to allow the app's login to send from it
      fromEmail: process.env['DUNNING_FROM_EMAIL'],
      replyTo: process.env['SMTP_BOARD_EMAIL'] || getEnv('SMTP_REPLY_TO'),
    }
  )
}

export async function previewFirstNotice(
  memberId: number,
  claim: DunningClaim,
  signer: Signer
): Promise<{ letter: DunningLetter; recipient: string | null }> {
  const member = await memberOrThrow(memberId)
  return { letter: firstNoticeLetter(member, claim, signer), recipient: recipientOf(member) }
}

export type SendResult =
  | { memberId: number; status: 'sent'; caseId: number }
  | { memberId: number; status: 'skipped'; reason: DunningSkipReason }

/**
 * Each member in a transaction of their own, with the mail sent inside it: a
 * failed mail leaves no case behind, and one failure doesn't stop the others.
 * If the commit itself fails after the mail went out, the member has a notice
 * without a case; rare, and the better side to fail on than a case without mail.
 */
async function sendFirstNoticeTo(memberId: number, claim: DunningClaim, signer: Signer): Promise<number> {
  const [member] = await db.select().from(members).where(eq(members.id, memberId))
  if (!member) throw new Skip('notFound')
  if (member.payment === false) throw new Skip('exempt')
  const to = recipientOf(member)
  if (!to) throw new Skip('noEmail')
  const letter = firstNoticeLetter(member, claim, signer)

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_NAMESPACE}::int, ${memberId}::int)`)
    const open = await tx
      .select({ semesters: dunningCases.semesters })
      .from(dunningCases)
      .where(and(eq(dunningCases.memberId, memberId), eq(dunningCases.status, 'open')))
    if (open.some((row) => row.semesters.some((s) => claim.semesters.includes(s)))) {
      throw new Skip('duplicate')
    }
    const [row] = await tx
      .insert(dunningCases)
      .values({
        memberId,
        semesters: claim.semesters,
        semesterFeeCents: letter.semesterFeeCents,
        chargebackFeeCents: letter.chargebackFeeCents,
        amountCents: letter.amountCents,
        dueDate: claim.dueDate,
        firstDueDate: claim.dueDate,
        recipientEmail: to,
        signerName: signer.name,
        signerPhone: letter.signerPhone,
        freeText: letter.freeText,
        firstSentBy: signer.uid,
      })
      .returning({ id: dunningCases.id })
    const caseId = (row as { id: number }).id
    try {
      await sendNotice(to, letter, caseId)
    } catch (err) {
      logger.error('Dunning notice not sent', { caseId, memberId, err: String(err) })
      throw new Skip('sendFailed')
    }
    return caseId
  })
}

export async function sendFirstNotices(
  memberIds: number[],
  claim: DunningClaim,
  signer: Signer
): Promise<SendResult[]> {
  assertFutureDueDate(claim.dueDate)
  dunningConfig()
  const results: SendResult[] = []
  for (const memberId of memberIds) {
    try {
      const caseId = await sendFirstNoticeTo(memberId, claim, signer)
      useAuditLog().logDunningSent(caseId, memberId, 1, signer.uid)
      results.push({ memberId, status: 'sent', caseId })
    } catch (err) {
      // Never abort the loop: the board has to learn who already got the mail
      if (!(err instanceof Skip)) logger.error('Dunning notice failed', { memberId, err: String(err) })
      results.push({ memberId, status: 'skipped', reason: err instanceof Skip ? err.reason : 'sendFailed' })
    }
  }
  return results
}

function assertSecondNoticeAllowed(row: DunningCase): void {
  if (row.status !== 'open' || row.stage !== 1) {
    throw new HTTPException(StatusCodes.CONFLICT, { message: 'Second notice not possible for this case' })
  }
  if (row.dueDate >= today()) {
    throw new HTTPException(StatusCodes.CONFLICT, { message: 'The due date has not passed yet' })
  }
}

export async function previewSecondNotice(
  id: number,
  options: DunningNoticeOptions,
  signer: Signer
): Promise<{ letter: DunningLetter; recipient: string | null }> {
  const row = await caseOrThrow(id)
  assertSecondNoticeAllowed(row)
  const member = await memberOrThrow(row.memberId)
  return { letter: secondNoticeLetter(member, row, options, signer), recipient: recipientOf(member) }
}

/** Always a deliberate click by the board: nothing sends a second notice on its own */
export async function sendSecondNotice(
  id: number,
  options: DunningNoticeOptions,
  signer: Signer
): Promise<void> {
  assertFutureDueDate(options.dueDate)
  dunningConfig()
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(dunningCases).where(eq(dunningCases.id, id)).for('update')
    if (!row) throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Dunning case not found' })
    assertSecondNoticeAllowed(row)
    // Through tx: a second connection here could starve the pool under load
    const [member] = await tx.select().from(members).where(eq(members.id, row.memberId))
    if (!member) throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Member not found' })
    const to = recipientOf(member)
    if (!to) throw new HTTPException(StatusCodes.CONFLICT, { message: 'Member has no email address' })
    const letter = secondNoticeLetter(member, row, options, signer)
    await tx
      .update(dunningCases)
      .set({
        stage: 2,
        dueDate: options.dueDate,
        recipientEmail: to,
        signerName: signer.name,
        signerPhone: letter.signerPhone,
        freeText: letter.freeText,
        secondSentAt: new Date(),
        secondSentBy: signer.uid,
        updatedAt: new Date(),
      })
      .where(eq(dunningCases.id, id))
    await sendNotice(to, letter, id)
    useAuditLog().logDunningSent(id, row.memberId, 2, signer.uid)
  })
}

export async function listCases(status?: DunningCase['status']): Promise<unknown[]> {
  return db
    .select({
      id: dunningCases.id,
      memberId: dunningCases.memberId,
      firstName: members.firstName,
      lastName: members.lastName,
      membershipNumber: members.membershipNumber,
      membershipEndDate: members.membershipEndDate,
      semesters: dunningCases.semesters,
      amountCents: dunningCases.amountCents,
      chargebackFeeCents: dunningCases.chargebackFeeCents,
      stage: dunningCases.stage,
      dueDate: dunningCases.dueDate,
      status: dunningCases.status,
      recipientEmail: dunningCases.recipientEmail,
      firstSentAt: dunningCases.firstSentAt,
      firstSentBy: dunningCases.firstSentBy,
      secondSentAt: dunningCases.secondSentAt,
      secondSentBy: dunningCases.secondSentBy,
      closedAt: dunningCases.closedAt,
      closedBy: dunningCases.closedBy,
    })
    .from(dunningCases)
    .innerJoin(members, eq(dunningCases.memberId, members.id))
    .where(status ? eq(dunningCases.status, status) : undefined)
    .orderBy(desc(dunningCases.firstSentAt))
}

export async function setStatus(id: number, status: DunningCase['status'], operatorUid: string): Promise<void> {
  await caseOrThrow(id)
  const closed = status !== 'open'
  await db
    .update(dunningCases)
    .set({
      status,
      closedAt: closed ? new Date() : null,
      closedBy: closed ? operatorUid : null,
      updatedAt: new Date(),
    })
    .where(eq(dunningCases.id, id))
  useAuditLog().logDunningStatusChanged(id, status, operatorUid)
}

/** The notice as last sent, for download */
export async function casePdf(id: number): Promise<Uint8Array<ArrayBuffer>> {
  const row = await caseOrThrow(id)
  const member = await memberOrThrow(row.memberId)
  const second = row.stage === 2
  const letter = letterFor(
    member,
    {
      stage: second ? 2 : 1,
      semesters: row.semesters,
      semesterFeeCents: row.semesterFeeCents,
      chargebackFeeCents: row.chargebackFeeCents,
      amountCents: row.amountCents,
      dueDate: row.dueDate,
      firstSentAt: second ? row.firstSentAt : null,
      previousDueDate: second ? row.firstDueDate : null,
      signerName: row.signerName,
      signerPhone: row.signerPhone,
      freeText: row.freeText,
    },
    second && row.secondSentAt ? row.secondSentAt : row.firstSentAt
  )
  return generateDunningPdf(letter)
}
