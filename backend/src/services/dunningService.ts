import { createHash } from 'node:crypto'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { sql } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { db } from '../db/index'
import { dunningCases, members, sepaRunItems, sepaRuns } from '../db/schema'
import { logger } from '../common/logger'
import { getConfig } from '../config'
import { semesterPeriod, type DunningClaim, type DunningNoticeOptions, type DunningSkipReason } from '../models/dunning'
import { useAuditLog } from './auditLog'
import { composeDunningEmail, generateDunningPdf, letterFromSnapshot, snapshotOf, type DunningLetter, type ReturnLine } from './dunningLetter'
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

function dunningConfig(): { semesterFeeCents: number; bankDetails: string; footer: string } {
  const { bankDetails, footer, semesterFeeCents } = getConfig().dunning
  if (!bankDetails) {
    throw new HTTPException(StatusCodes.SERVICE_UNAVAILABLE, {
      message: 'DUNNING_BANK_DETAILS is not configured',
    })
  }
  return { semesterFeeCents, bankDetails, footer }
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
  signer: Signer,
  returnItems?: ReturnLine[]
): DunningLetter =>
  letterFor(member, {
    stage: 2,
    ...(returnItems ? { returnItems } : {}),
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
    [{ filename: letter.returnItems ? 'Ruecklastschrift.pdf' : 'Mahnung.pdf', content: Buffer.from(pdf), contentType: 'application/pdf' }],
    {
      // Optional, as the mail server has to allow the app's login to send from it
      fromEmail: getConfig().dunning.fromEmail,
      replyTo: getConfig().smtp.boardEmail,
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

type DunningExecutor = Pick<typeof db, 'select'>

/** Does the membership overlap every claimed semester? Partly covered claims are the board's call, per semester */
function coversSemesters(member: Member, semesters: string[]): boolean {
  return semesters.every((semester) => {
    const { start, end } = semesterPeriod(semester)
    return member.membershipStartDate <= end && (!member.membershipEndDate || member.membershipEndDate >= start)
  })
}

/** Why a member gets no first notice for this claim, or null; the cases are read through `executor` */
async function skipReasonFor(
  executor: DunningExecutor,
  member: Member | undefined,
  claim: DunningClaim
): Promise<DunningSkipReason | null> {
  if (!member) return 'notFound'
  if (member.payment === false) return 'exempt'
  if (member.isHonoraryMember || member.membershipType === 'honorary') return 'honorary'
  if (!coversSemesters(member, claim.semesters)) return 'notMember'
  if (!recipientOf(member)) return 'noEmail'
  const cases = await executor
    .select({ semesters: dunningCases.semesters, status: dunningCases.status })
    .from(dunningCases)
    .where(and(eq(dunningCases.memberId, member.id), inArray(dunningCases.status, ['open', 'paid'])))
  const overlaps = (status: 'open' | 'paid'): boolean =>
    cases.some((row) => row.status === status && row.semesters.some((s) => claim.semesters.includes(s)))
  if (overlaps('open')) return 'duplicate'
  if (overlaps('paid') && !claim.overridePaid) return 'alreadyPaid'
  return null
}

/** Identifies one selection and claim; the send must present the hash its dry run returned */
export function claimHash(memberIds: number[], claim: DunningClaim): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        ids: [...new Set(memberIds)].sort((a, b) => a - b),
        semesters: [...claim.semesters].sort(),
        dueDate: claim.dueDate,
        chargebackFeeCents: claim.chargebackFeeCents,
        overridePaid: claim.overridePaid,
      })
    )
    .digest('hex')
}

export type DryRunResult = {
  count: number
  total: number
  hash: string
  skipped: Array<{ memberId: number; reason: DunningSkipReason }>
}

/** What a send would do right now, without sending: how many mails, who is left out, and the hash to confirm with */
export async function dryRunFirstNotices(memberIds: number[], claim: DunningClaim): Promise<DryRunResult> {
  assertFutureDueDate(claim.dueDate)
  const unique = [...new Set(memberIds)]
  const rows = unique.length ? await db.select().from(members).where(inArray(members.id, unique)) : []
  const byId = new Map(rows.map((m) => [m.id, m]))
  const skipped: DryRunResult['skipped'] = []
  for (const memberId of unique) {
    const reason = await skipReasonFor(db, byId.get(memberId), claim)
    if (reason) skipped.push({ memberId, reason })
  }
  return { count: unique.length - skipped.length, total: unique.length, hash: claimHash(unique, claim), skipped }
}

/**
 * Each member in a transaction of their own, with the mail sent inside it: a
 * failed mail leaves no case behind, and one failure doesn't stop the others.
 * If the commit itself fails after the mail went out, the member has a notice
 * without a case; rare, and the better side to fail on than a case without mail.
 */
async function sendFirstNoticeTo(memberId: number, claim: DunningClaim, signer: Signer): Promise<number> {
  const [member] = await db.select().from(members).where(eq(members.id, memberId))
  const early = await skipReasonFor(db, member, claim)
  if (early) throw new Skip(early)
  const to = recipientOf(member as Member) as string
  const letter = firstNoticeLetter(member as Member, claim, signer)

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_NAMESPACE}::int, ${memberId}::int)`)
    // Again under the lock: a concurrent send for the same member has committed by now
    const late = await skipReasonFor(tx, member, claim)
    if (late) throw new Skip(late)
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
        letterSnapshot: snapshotOf(letter),
        firstSentAt: new Date(),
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
  signer: Signer,
  confirmHash: string
): Promise<SendResult[]> {
  assertFutureDueDate(claim.dueDate)
  dunningConfig()
  if (confirmHash !== claimHash(memberIds, claim)) {
    throw new HTTPException(StatusCodes.CONFLICT, {
      message: 'The selection or the claim changed since the dry run; run the dry run again',
    })
  }
  const results: SendResult[] = []
  for (const memberId of new Set(memberIds)) {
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
  if (row.origin === 'sepa_return' && !row.letterSnapshot) {
    // The Rücklastschrift-Info is the first notice; without it there is nothing to follow up
    throw new HTTPException(StatusCodes.CONFLICT, { message: 'The return-debit notice was not sent yet' })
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
  const returnItems = row.origin === 'sepa_return' ? await returnItemsOf(db, row.id) : undefined
  return { letter: secondNoticeLetter(member, row, options, signer, returnItems), recipient: recipientOf(member) }
}

/** The returned direct debits a return-debit case consists of (its amount is their sum) */
export async function returnItemsOf(exec: Pick<typeof db, 'select'>, caseId: number): Promise<ReturnLine[]> {
  const rows = await exec
    .select({
      amountCents: sepaRunItems.amountCents,
      feeCents: sepaRunItems.returnFeeCents,
      mandateRef: sepaRunItems.mandateRef,
      collectionDate: sepaRuns.collectionDate,
    })
    .from(sepaRunItems)
    .innerJoin(sepaRuns, eq(sepaRuns.id, sepaRunItems.runId))
    .where(eq(sepaRunItems.dunningCaseId, caseId))
    .orderBy(sepaRuns.collectionDate, sepaRunItems.id)
  return rows.map((r) => ({ ...r, feeCents: r.feeCents ?? 0 }))
}

function assertReturnNoticeAllowed(row: DunningCase): void {
  if (row.origin !== 'sepa_return' || row.status !== 'open' || row.stage !== 1 || row.letterSnapshot) {
    throw new HTTPException(StatusCodes.CONFLICT, { message: 'No return-debit notice possible for this case' })
  }
}

const returnNoticeLetter = (member: Member, row: DunningCase, options: DunningNoticeOptions, signer: Signer, returnItems: ReturnLine[]): DunningLetter =>
  letterFor(member, {
    stage: 1,
    returnItems,
    semesters: [],
    semesterFeeCents: 0,
    chargebackFeeCents: row.chargebackFeeCents,
    amountCents: row.amountCents,
    dueDate: options.dueDate,
    firstSentAt: null,
    previousDueDate: null,
    signerName: signer.name,
    signerPhone: options.signerPhone || null,
    freeText: options.freeText || null,
  })

export async function previewReturnNotice(
  id: number,
  options: DunningNoticeOptions,
  signer: Signer
): Promise<{ letter: DunningLetter; recipient: string | null }> {
  const row = await caseOrThrow(id)
  assertReturnNoticeAllowed(row)
  const member = await memberOrThrow(row.memberId)
  return { letter: returnNoticeLetter(member, row, options, signer, await returnItemsOf(db, id)), recipient: recipientOf(member) }
}

/** The Rücklastschrift-Info: first notice of a return case, only by a click of the board */
export async function sendReturnNotice(id: number, options: DunningNoticeOptions, signer: Signer): Promise<void> {
  assertFutureDueDate(options.dueDate)
  dunningConfig()
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(dunningCases).where(eq(dunningCases.id, id)).for('update')
    if (!row) throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Dunning case not found' })
    assertReturnNoticeAllowed(row)
    const [member] = await tx.select().from(members).where(eq(members.id, row.memberId))
    if (!member) throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Member not found' })
    const to = recipientOf(member)
    if (!to) throw new HTTPException(StatusCodes.CONFLICT, { message: 'Member has no email address' })
    const letter = returnNoticeLetter(member, row, options, signer, await returnItemsOf(tx, id))
    await tx
      .update(dunningCases)
      .set({
        dueDate: options.dueDate,
        firstDueDate: options.dueDate,
        recipientEmail: to,
        signerName: signer.name,
        signerPhone: letter.signerPhone,
        freeText: letter.freeText,
        letterSnapshot: snapshotOf(letter),
        firstSentAt: new Date(),
        firstSentBy: signer.uid,
        updatedAt: new Date(),
      })
      .where(eq(dunningCases.id, id))
    await sendNotice(to, letter, id)
    useAuditLog().logDunningSent(id, row.memberId, 1, signer.uid)
  })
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
    const returnItems = row.origin === 'sepa_return' ? await returnItemsOf(tx, id) : undefined
    const letter = secondNoticeLetter(member, row, options, signer, returnItems)
    await tx
      .update(dunningCases)
      .set({
        stage: 2,
        dueDate: options.dueDate,
        recipientEmail: to,
        signerName: signer.name,
        signerPhone: letter.signerPhone,
        freeText: letter.freeText,
        letterSnapshot: snapshotOf(letter),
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
      origin: dunningCases.origin,
      noticeSent: sql<boolean>`${dunningCases.letterSnapshot} is not null`,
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
    .orderBy(desc(sql`coalesce(${dunningCases.firstSentAt}, ${dunningCases.createdAt})`))
}

/** open can be closed as paid or cancelled; a closed case only goes back to open, with a reason */
const allowedTransition = (from: DunningCase['status'], to: DunningCase['status']): boolean =>
  from === 'open' ? to !== 'open' : to === 'open'

export async function setStatus(
  id: number,
  status: DunningCase['status'],
  operatorUid: string,
  reason?: string
): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(dunningCases).where(eq(dunningCases.id, id)).for('update')
    if (!row) throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Dunning case not found' })
    if (!allowedTransition(row.status, status)) {
      throw new HTTPException(StatusCodes.CONFLICT, { message: `A ${row.status} case cannot become ${status}` })
    }
    if (status === 'open' && !reason?.trim()) {
      throw new HTTPException(StatusCodes.BAD_REQUEST, { message: 'A reason is required to reopen a case' })
    }
    const closed = status !== 'open'
    await tx
      .update(dunningCases)
      .set({
        status,
        closedAt: closed ? new Date() : null,
        closedBy: closed ? operatorUid : null,
        updatedAt: new Date(),
      })
      .where(eq(dunningCases.id, id))
  })
  useAuditLog().logDunningStatusChanged(id, status, operatorUid, reason)
}

/**
 * The notice as last sent, from the letter stored at send time. A case from
 * before snapshots is rebuilt from the current member row and settings, so
 * its PDF can differ from what went out; `rebuilt` tells the caller.
 */
export async function casePdf(id: number): Promise<{ pdf: Uint8Array<ArrayBuffer>; rebuilt: boolean }> {
  const row = await caseOrThrow(id)
  if (row.origin === 'sepa_return' && !row.letterSnapshot) {
    throw new HTTPException(StatusCodes.CONFLICT, { message: 'The return-debit notice was not sent yet' })
  }
  const stored = letterFromSnapshot(row.letterSnapshot)
  if (stored) return { pdf: await generateDunningPdf(stored), rebuilt: false }
  logger.warn('Dunning case without letter snapshot, PDF rebuilt from current data', { caseId: id })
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
    second && row.secondSentAt ? row.secondSentAt : (row.firstSentAt ?? row.createdAt)
  )
  return { pdf: await generateDunningPdf(letter), rebuilt: true }
}
