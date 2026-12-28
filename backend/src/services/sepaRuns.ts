// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * SEPA direct-debit runs: one run is one pain.008 file (one collection date).
 *
 *   draft --send prenotifications--> prenotified --export--> exported
 *     \________________ cancel ______/
 *
 * - draft: items are chosen from the eligible members, amount, date and
 *   remittance text can still change, items can be removed. Once the first
 *   prenotification is claimed nothing may change any more (the notice states
 *   amount and date); single items can still be taken out (not exported).
 * - prenotified: every item got its mail (retried per item). An item is
 *   claimed (prenotify_claimed_at, stale after 5 minutes) before its mail
 *   goes out and counts as notified (prenotified_at) only once the mail was
 *   accepted, so a crash re-sends at most that one mail and never skips one.
 *   A background worker per run (DB lock) does the sending.
 * - exported: the XML was built, validated, and stored encrypted with its
 *   SHA-256; a repeated export returns the stored file, never a new one.
 * IBANs are decrypted only for the check and the file, never stored in
 * plain text and never written to the audit log.
 */
import { createHash } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { decrypt, decryptSafe, encrypt, fingerprint, maskIban } from '../common/crypto'
import { logger } from '../common/logger'
import { getConfig } from '../config'
import { db } from '../db/db'
import { members, sepaMemberFlags, sepaRunItems, sepaRuns } from '../db/schema'
import { useAuditLog } from './auditLog'
import { sendMail } from './emailService'
import { sepaCreditorFromConfig } from './sepa/creditor'
import { buildPain008 } from './sepa/pain008'
import { collectionDateProblem, debtorOf, exportRecheck, planRun, runInput, type Excluded, type MemberForRun } from './sepa/runPlan'
import { addDays } from './sepa/targetCalendar'
import { validatePain008 } from './sepa/validate'
import { berlinDay } from './sepaMandate'
import { composePrenotification } from './sepaPrenotification'

export type RunStatus = 'draft' | 'prenotified' | 'exported' | 'cancelled'
type Run = typeof sepaRuns.$inferSelect

export const fail = (status: number, message: string, extra?: Record<string, unknown>): HTTPException =>
  new HTTPException(status as 400, extra ? { res: Response.json({ error: message, ...extra }, { status }) } : { message })

const today = (): string => berlinDay(new Date())

export const sepaSettings = (): {
  configured: boolean
  prenotificationDays: number
  defaultAmountCents: number
  defaultRemittance: string
  creditorId: string | null
} => {
  const cfg = getConfig()
  return {
    configured: sepaCreditorFromConfig(cfg.sepa) !== null,
    prenotificationDays: cfg.sepa.prenotificationDays,
    defaultAmountCents: cfg.dunning.semesterFeeCents,
    defaultRemittance: `${cfg.org.shortName} Mitgliedsbeitrag`.slice(0, 140),
    creditorId: cfg.sepa.creditorId ?? null,
  }
}

function creditor(): NonNullable<ReturnType<typeof sepaCreditorFromConfig>> {
  const c = sepaCreditorFromConfig(getConfig().sepa)
  if (!c) throw fail(StatusCodes.SERVICE_UNAVAILABLE, 'SEPA creditor id and IBAN are not configured')
  return c
}

function checkDate(date: string): void {
  const problem = collectionDateProblem(date, today(), getConfig().sepa.prenotificationDays)
  if (problem) throw fail(StatusCodes.UNPROCESSABLE_ENTITY, 'Invalid collection date', { code: problem })
}

type MemberRow = typeof members.$inferSelect
const toRunMember = (m: MemberRow): MemberForRun => ({
  id: m.id,
  membershipNumber: m.membershipNumber,
  firstName: m.firstName,
  lastName: m.lastName,
  accountHolder: m.accountHolder,
  iban: decryptSafe(m.ibanEncrypted),
  bic: decryptSafe(m.bicEncrypted),
  email: m.emailPrivate?.trim() || m.emailUniversity?.trim() || null,
  country: m.country,
  street: m.street,
  houseNumber: m.houseNumber,
  postalCode: m.postalCode,
  city: m.city,
  paymentMethod: m.paymentMethod,
  payment: m.payment,
  sepaMandateSignedOn: m.sepaMandateSignedOn,
  membershipEndDate: m.membershipEndDate,
})

const nameOf = (m: { firstName: string; lastName: string }): string => `${m.firstName} ${m.lastName}`.trim()

const CLAIM_STALE_MS = 5 * 60_000
const LOCK_STALE_MS = 10 * 60_000
/** The XML is kept this long after the collection date: 13 months to refund unauthorised debits, plus a month */
export const XML_RETENTION_MONTHS = 14
const staleBefore = (ms: number): Date => new Date(Date.now() - ms)

/** Members who already sit in another open run with this collection date */
async function membersInOtherRuns(collectionDate: string, exceptRunId: number, exec: Pick<typeof db, 'select'> = db): Promise<Set<number>> {
  const rows = await exec
    .select({ memberId: sepaRunItems.memberId })
    .from(sepaRunItems)
    .innerJoin(sepaRuns, eq(sepaRuns.id, sepaRunItems.runId))
    .where(
      and(
        eq(sepaRuns.collectionDate, collectionDate),
        ne(sepaRuns.status, 'cancelled'),
        ne(sepaRuns.id, exceptRunId),
        isNull(sepaRunItems.removedAt),
        isNotNull(sepaRunItems.memberId)
      )
    )
  return new Set(rows.map((r) => r.memberId as number))
}

async function plan(collectionDate: string, amountCents: number, remittance: string, endToEnd: (m: MemberForRun) => string, exceptRunId = 0, exec: Pick<typeof db, 'select'> = db) {
  const inOtherRun = await membersInOtherRuns(collectionDate, exceptRunId, exec)
  const rows = await exec.select().from(members).where(eq(members.paymentMethod, 'direct_debit'))
  const flags = new Map((await exec.select().from(sepaMemberFlags)).map((f) => [f.memberId, f]))
  const withFlags = (m: MemberRow): MemberForRun => ({
    ...toRunMember(m),
    invalidMandateSignedOn: flags.get(m.id)?.invalidMandateSignedOn ?? null,
    invalidIbanFingerprint: flags.get(m.id)?.invalidIbanFingerprint ?? null,
  })
  const result = planRun(rows.map(withFlags), {
    fingerprintOf: fingerprint,
    today: today(),
    collectionDate,
    amountCents,
    remittance,
    mandatePrefix: getConfig().sepa.mandatePrefix,
    creditor: creditor(),
    inOtherRun,
    endToEndId: endToEnd,
  })
  if (result.global.length > 0) {
    // Config or code problem, not a member's: block with the paths (no personal data in them)
    throw fail(StatusCodes.CONFLICT, 'SEPA settings or data are invalid', { problems: result.global })
  }
  return { ...result, rows }
}

/** Names for the excluded list, so the treasurer sees who, not an index */
async function withNames(excluded: Excluded[], exec: Pick<typeof db, 'select'> = db) {
  if (excluded.length === 0) return []
  const rows = await exec
    .select({ id: members.id, firstName: members.firstName, lastName: members.lastName, membershipNumber: members.membershipNumber })
    .from(members)
    .where(inArray(members.id, excluded.map((e) => e.memberId)))
  const byId = new Map(rows.map((r) => [r.id, r]))
  return excluded.map((e) => {
    const m = byId.get(e.memberId)
    return { memberId: e.memberId, name: m ? nameOf(m) : '', membershipNumber: m?.membershipNumber ?? null, reasons: e.reasons }
  })
}

export async function listRuns(): Promise<Run[]> {
  const rows = await db.select().from(sepaRuns).orderBy(desc(sepaRuns.id))
  return rows.map(({ xmlEncrypted: _x, ...rest }) => ({ ...rest, xmlEncrypted: null }))
}

async function getRunRow(id: number): Promise<Run> {
  const [run] = await db.select().from(sepaRuns).where(eq(sepaRuns.id, id))
  if (!run) throw fail(StatusCodes.NOT_FOUND, 'SEPA run not found')
  return run
}

const isLocked = (run: Pick<Run, 'prenotifyLockAt'>): boolean => !!run.prenotifyLockAt && run.prenotifyLockAt > staleBefore(LOCK_STALE_MS)

async function itemsOf(runId: number) {
  return db
    .select({
      id: sepaRunItems.id,
      memberId: sepaRunItems.memberId,
      membershipNumber: members.membershipNumber,
      firstName: members.firstName,
      lastName: members.lastName,
      amountCents: sepaRunItems.amountCents,
      mandateRef: sepaRunItems.mandateRef,
      mandateSignedOn: sepaRunItems.mandateSignedOn,
      endToEndId: sepaRunItems.endToEndId,
      prenotifiedAt: sepaRunItems.prenotifiedAt,
      prenotificationError: sepaRunItems.prenotificationError,
      removedAt: sepaRunItems.removedAt,
      returnStatus: sepaRunItems.returnStatus,
      returnCode: sepaRunItems.returnCode,
      returnedOn: sepaRunItems.returnedOn,
      returnFeeCents: sepaRunItems.returnFeeCents,
      returnedAt: sepaRunItems.returnedAt,
      dunningCaseId: sepaRunItems.dunningCaseId,
    })
    .from(sepaRunItems)
    .leftJoin(members, eq(members.id, sepaRunItems.memberId))
    .where(eq(sepaRunItems.runId, runId))
    .orderBy(asc(members.lastName), asc(members.firstName), asc(sepaRunItems.id))
}

/** The run with its items; a draft also lists who is left out and why */
export async function getRun(id: number) {
  const { xmlEncrypted: _x, ...rest } = await getRunRow(id)
  const run = { ...rest, prenotifying: isLocked(rest) }
  const items = (await itemsOf(id)).map(({ firstName, lastName, ...item }) => ({
    ...item,
    // The member may be gone (the item keeps no name on purpose)
    name: item.memberId === null ? '' : nameOf({ firstName: firstName ?? '', lastName: lastName ?? '' }),
  }))
  let excluded: Awaited<ReturnType<typeof withNames>> = []
  if (run.status === 'draft') {
    const inRun = new Set(items.map((i) => i.memberId))
    const first = items.find((i) => !i.removedAt)
    const p = await plan(run.collectionDate, first?.amountCents ?? 1, run.remittanceInfo, (m) => `X${m.id}`, id)
    excluded = await withNames(p.excluded.filter((e) => !inRun.has(e.memberId)))
  }
  return { run, items, excluded, summary: returnSummary(items) }
}

/** Collected = debited minus returned; bank fees are not part of it (they go into the dunning case) */
function returnSummary(items: { amountCents: number; removedAt: Date | null; returnStatus: string | null; returnFeeCents: number | null }[]) {
  const live = items.filter((i) => !i.removedAt)
  const returned = live.filter((i) => i.returnStatus === 'returned')
  const debitedCents = live.reduce((sum, i) => sum + i.amountCents, 0)
  const returnedCents = returned.reduce((sum, i) => sum + i.amountCents, 0)
  return {
    debitedCents,
    returnedCount: returned.length,
    returnedCents,
    returnFeeCents: returned.reduce((sum, i) => sum + (i.returnFeeCents ?? 0), 0),
    collectedCents: debitedCents - returnedCents,
  }
}

const recount = async (runId: number, exec: Pick<typeof db, 'update'> = db): Promise<void> => {
  await exec
    .update(sepaRuns)
    .set({
      itemCount: sql`(select count(*) from sepa_run_items where run_id = ${runId} and removed_at is null)`,
      totalCents: sql`(select coalesce(sum(amount_cents), 0) from sepa_run_items where run_id = ${runId} and removed_at is null)`,
    })
    .where(eq(sepaRuns.id, runId))
}

export type CreateRun = { collectionDate: string; amountCents: number; remittanceInfo: string }

/** Arbitrary constants: lock namespaces (creating runs, one at a time) */
const CREATE_LOCK = 7402

export async function createRun(input: CreateRun, operatorUid: string) {
  checkDate(input.collectionDate)
  const runId = await db.transaction(async (tx) => {
    // One create at a time: a double click must not make two runs, and the
    // other-run check below must see the first one
    await tx.execute(sql`select pg_advisory_xact_lock(${CREATE_LOCK}::int)`)
    const [twin] = await tx
      .select({ id: sepaRuns.id })
      .from(sepaRuns)
      .where(
        and(
          eq(sepaRuns.createdBy, operatorUid),
          eq(sepaRuns.collectionDate, input.collectionDate),
          eq(sepaRuns.remittanceInfo, input.remittanceInfo),
          ne(sepaRuns.status, 'cancelled'),
          sql`${sepaRuns.createdAt} > now() - interval '1 minute'`
        )
      )
      .limit(1)
    if (twin) throw fail(StatusCodes.CONFLICT, 'The same run was created a moment ago', { code: 'duplicate_run', runId: twin.id })

    // Through tx: a second connection here deadlocks once every pool connection waits for the lock
    const { candidates, excluded } = await plan(input.collectionDate, input.amountCents, input.remittanceInfo, (m) => `PLAN${m.id}`, 0, tx)
    if (candidates.length === 0) throw fail(StatusCodes.CONFLICT, 'No member can be debited', { excluded: await withNames(excluded, tx) })

    const [seq] = await tx.execute<{ id: string }>(sql`select nextval(pg_get_serial_sequence('sepa_runs', 'id')) as id`)
    const id = Number((seq as { id: string }).id)
    await tx.insert(sepaRuns).values({
      id,
      createdBy: operatorUid,
      collectionDate: input.collectionDate,
      remittanceInfo: input.remittanceInfo,
      msgId: `SDD-${today().replaceAll('-', '')}-${id}`,
      itemCount: candidates.length,
      totalCents: candidates.length * input.amountCents,
    })
    await tx.insert(sepaRunItems).values(
      candidates.map((c) => ({
        runId: id,
        memberId: c.member.id,
        amountCents: input.amountCents,
        mandateRef: c.mandateRef,
        mandateSignedOn: c.transaction.mandateSignedOn,
        endToEndId: `R${id}M${c.member.id}`,
        ibanFingerprint: fingerprint(c.member.iban as string),
      }))
    )
    useAuditLog().logSepaRun(
      'SEPA_RUN_CREATED',
      id,
      { items: candidates.length, excluded: excluded.length, totalCents: candidates.length * input.amountCents, collectionDate: input.collectionDate },
      operatorUid
    )
    return id
  })
  return getRun(runId)
}

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** The run row, locked for the rest of the transaction: edits, removals and claims queue up here */
export async function lockRun(tx: Tx, id: number): Promise<Run> {
  const [run] = await tx.select().from(sepaRuns).where(eq(sepaRuns.id, id)).for('update')
  if (!run) throw fail(StatusCodes.NOT_FOUND, 'SEPA run not found')
  return run
}

const noticeStarted = sql`(${sepaRunItems.prenotifiedAt} is not null or ${sepaRunItems.prenotifyClaimedAt} is not null)`

export type UpdateRun = { collectionDate?: string; amountCents?: number; remittanceInfo?: string }

export async function updateRun(id: number, input: UpdateRun, operatorUid: string) {
  if (input.collectionDate !== undefined) checkDate(input.collectionDate)
  await db.transaction(async (tx) => {
    // A date change must see the runs of other creates and moves: same lock as createRun
    if (input.collectionDate !== undefined) await tx.execute(sql`select pg_advisory_xact_lock(${CREATE_LOCK}::int)`)
    const run = await lockRun(tx, id)
    if (run.status !== 'draft') throw fail(StatusCodes.CONFLICT, 'Only a draft can be changed')
    const [started] = await tx
      .select({ id: sepaRunItems.id })
      .from(sepaRunItems)
      .where(and(eq(sepaRunItems.runId, id), noticeStarted))
      .limit(1)
    if (started) throw fail(StatusCodes.CONFLICT, 'Prenotifications were already sent; cancel the run instead')
    if (input.collectionDate !== undefined && input.collectionDate !== run.collectionDate) {
      // Moving the date must not create a second debit of the same member on that day
      const taken = await membersInOtherRuns(input.collectionDate, id, tx)
      const mine = await tx
        .select({ memberId: sepaRunItems.memberId })
        .from(sepaRunItems)
        .where(and(eq(sepaRunItems.runId, id), isNull(sepaRunItems.removedAt)))
      if (mine.some((m) => m.memberId !== null && taken.has(m.memberId))) {
        throw fail(StatusCodes.CONFLICT, 'A member is already in another run on that date', { code: 'in_other_run' })
      }
    }
    // The amount lives on the items: with nothing else to change there is no run column to set
    const onRun = {
      ...(input.collectionDate !== undefined ? { collectionDate: input.collectionDate } : {}),
      ...(input.remittanceInfo !== undefined ? { remittanceInfo: input.remittanceInfo } : {}),
    }
    if (Object.keys(onRun).length > 0) await tx.update(sepaRuns).set(onRun).where(eq(sepaRuns.id, id))
    if (input.amountCents !== undefined) {
      await tx.update(sepaRunItems).set({ amountCents: input.amountCents }).where(eq(sepaRunItems.runId, id))
      await recount(id, tx)
    }
  })
  useAuditLog().logSepaRun('SEPA_RUN_UPDATED', id, { fields: Object.keys(input).sort() }, operatorUid)
  return getRun(id)
}

/** draft -> prenotified once every remaining item has its notice */
async function completeIfNotified(runId: number, exec: Pick<typeof db, 'update' | 'select'> = db): Promise<void> {
  const [open] = await exec
    .select({ n: sql<number>`count(*)::int` })
    .from(sepaRunItems)
    .where(and(eq(sepaRunItems.runId, runId), isNull(sepaRunItems.removedAt), isNull(sepaRunItems.prenotifiedAt)))
  const [any] = await exec
    .select({ n: sql<number>`count(*)::int` })
    .from(sepaRunItems)
    .where(and(eq(sepaRunItems.runId, runId), isNull(sepaRunItems.removedAt)))
  if ((open?.n ?? 1) === 0 && (any?.n ?? 0) > 0) {
    await exec.update(sepaRuns).set({ status: 'prenotified' }).where(and(eq(sepaRuns.id, runId), eq(sepaRuns.status, 'draft')))
  }
}

/**
 * Takes a member out of a run. Before any notice the item is deleted; after
 * its notice it stays as a record (removed_at) and is not exported.
 */
export async function removeItem(runId: number, itemId: number, operatorUid: string) {
  const afterNotice = await db.transaction(async (tx) => {
    const run = await lockRun(tx, runId)
    if (run.status !== 'draft' && run.status !== 'prenotified') throw fail(StatusCodes.CONFLICT, 'The run is closed')
    const [item] = await tx
      .select()
      .from(sepaRunItems)
      .where(and(eq(sepaRunItems.id, itemId), eq(sepaRunItems.runId, runId), isNull(sepaRunItems.removedAt)))
    if (!item) throw fail(StatusCodes.NOT_FOUND, 'Item not found')
    const notified = item.prenotifiedAt !== null
    if (!notified && item.prenotifyClaimedAt && item.prenotifyClaimedAt > staleBefore(CLAIM_STALE_MS)) {
      throw fail(StatusCodes.CONFLICT, 'The mail of this member is being sent right now', { code: 'in_progress' })
    }
    if (notified) await tx.update(sepaRunItems).set({ removedAt: new Date() }).where(eq(sepaRunItems.id, itemId))
    else await tx.delete(sepaRunItems).where(eq(sepaRunItems.id, itemId))
    await recount(runId, tx)
    await completeIfNotified(runId, tx)
    return notified
  })
  useAuditLog().logSepaRun('SEPA_RUN_UPDATED', runId, { removedItemId: itemId, afterNotice }, operatorUid)
  return getRun(runId)
}

const sleep = (ms: number): Promise<void> => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve())

/** One mail per item every `delayMs`: the SMTP server must not see a burst */
export const DEFAULT_MAIL_DELAY_MS = 250

/** The check before the worker starts: 409/422 go to the board right away */
export async function startPrenotifications(id: number, operatorUid: string, delayMs = DEFAULT_MAIL_DELAY_MS) {
  const run = await getRunRow(id)
  if (run.status !== 'draft' && run.status !== 'prenotified') throw fail(StatusCodes.CONFLICT, 'Run is not open for prenotifications')
  if (isLocked(run)) throw fail(StatusCodes.CONFLICT, 'The mails of this run are being sent', { code: 'in_progress' })
  if (run.itemCount === 0) throw fail(StatusCodes.CONFLICT, 'The run has no items')
  checkDate(run.collectionDate)
  creditor()
  void processPrenotifications(id, operatorUid, delayMs).catch((err: unknown) =>
    logger.error('SEPA prenotification worker failed', { runId: id, err: String(err) })
  )
  return { started: true }
}

/**
 * Sends the missing prenotifications of one run (the worker; one per run,
 * guarded by the DB lock prenotify_lock_at). Per item: claim (under the run
 * lock, so edits cannot slip in), send, and only then set prenotified_at.
 * A failure releases the claim (if it is still ours) and records an error
 * class; the next call retries. Returns null if another worker holds the run.
 */
const running = new Map<number, Promise<unknown>>()
let stopping = false

export function processPrenotifications(id: number, operatorUid: string, delayMs = DEFAULT_MAIL_DELAY_MS) {
  const job = runWorker(id, operatorUid, delayMs).finally(() => running.delete(id))
  running.set(id, job)
  return job
}

async function runWorker(id: number, operatorUid: string, delayMs: number) {
  const locked = await db
    .update(sepaRuns)
    .set({ prenotifyLockAt: new Date() })
    .where(
      and(
        eq(sepaRuns.id, id),
        inArray(sepaRuns.status, ['draft', 'prenotified']),
        or(isNull(sepaRuns.prenotifyLockAt), lt(sepaRuns.prenotifyLockAt, staleBefore(LOCK_STALE_MS)))
      )
    )
    .returning()
  const run = locked[0]
  if (!run) return null
  let sent = 0
  let failed = 0
  try {
    checkDate(run.collectionDate)
    const c = creditor()
    const pending = await db
      .select({ item: sepaRunItems, member: members })
      .from(sepaRunItems)
      .leftJoin(members, eq(members.id, sepaRunItems.memberId))
      .where(and(eq(sepaRunItems.runId, id), isNull(sepaRunItems.prenotifiedAt), isNull(sepaRunItems.removedAt)))
      .orderBy(asc(sepaRunItems.id))
    for (const { item, member } of pending) {
      if (stopping) break
      await db.update(sepaRuns).set({ prenotifyLockAt: new Date() }).where(eq(sepaRuns.id, id))
      if (!member) {
        failed += 1
        await db.update(sepaRunItems).set({ prenotificationError: 'member_gone' }).where(eq(sepaRunItems.id, item.id))
        continue
      }
      const claimedAt = new Date()
      // The notice states what the rows say under the lock: an edit may have come in since the list was read
      const claimed = await db.transaction(async (tx) => {
        const current = await lockRun(tx, id)
        if (current.status !== 'draft' && current.status !== 'prenotified') return null
        const got = await tx
          .update(sepaRunItems)
          .set({ prenotifyClaimedAt: claimedAt })
          .where(
            and(
              eq(sepaRunItems.id, item.id),
              isNull(sepaRunItems.prenotifiedAt),
              isNull(sepaRunItems.removedAt),
              or(isNull(sepaRunItems.prenotifyClaimedAt), lt(sepaRunItems.prenotifyClaimedAt, staleBefore(CLAIM_STALE_MS)))
            )
          )
          .returning()
        return got[0] ? { run: current, item: got[0] } : null
      })
      if (!claimed) continue
      const to = member.emailPrivate?.trim() || member.emailUniversity?.trim()
      const iban = decryptSafe(member.ibanEncrypted)
      try {
        if (!to) throw new Error('no_email')
        if (!iban) throw new Error('no_iban')
        const mail = composePrenotification({
          firstName: member.firstName,
          amountCents: claimed.item.amountCents,
          collectionDate: claimed.run.collectionDate,
          mandateRef: claimed.item.mandateRef,
          creditorId: c.creditorId,
          creditorName: c.name,
          iban: maskIban(iban) ?? '',
          remittance: claimed.run.remittanceInfo,
        })
        await sendMail(to, mail.subject, mail.text, mail.html, { kind: 'sepa-prenotification', runId: id, memberId: member.id })
        // The notice names this IBAN: the export refuses a different one
        await db
          .update(sepaRunItems)
          .set({ prenotifiedAt: new Date(), prenotificationError: null, ibanFingerprint: fingerprint(iban) })
          .where(and(eq(sepaRunItems.id, item.id), eq(sepaRunItems.prenotifyClaimedAt, claimedAt)))
        sent += 1
      } catch (err) {
        failed += 1
        const code = err instanceof Error && ['no_email', 'no_iban'].includes(err.message) ? err.message : 'send_failed'
        await db
          .update(sepaRunItems)
          .set({ prenotifyClaimedAt: null, prenotificationError: code })
          .where(and(eq(sepaRunItems.id, item.id), isNull(sepaRunItems.prenotifiedAt), eq(sepaRunItems.prenotifyClaimedAt, claimedAt)))
        logger.warn('SEPA prenotification failed', { runId: id, memberId: member.id, code })
      }
      await sleep(delayMs)
    }
    await completeIfNotified(id)
  } finally {
    await db.update(sepaRuns).set({ prenotifyLockAt: null }).where(eq(sepaRuns.id, id))
  }
  useAuditLog().logSepaRun('SEPA_PRENOTIFICATIONS_SENT', id, { sent, failed }, operatorUid)
  return { sent, failed }
}

export type ExportedFile = { filename: string; xml: string; sha256: string }

/**
 * Builds the pain.008 file from the frozen items (amount, mandate, end-to-end
 * id) and the members' current bank details, validates it and stores it.
 * Only a fully prenotified run, only while the notices were early enough, and
 * only if every member is still who the notice went to (still a member, still
 * paying by direct debit, same IBAN); otherwise the 409 names the members.
 */
export async function exportRun(id: number, operatorUid: string): Promise<ExportedFile> {
  const done = await db.transaction(async (tx) => {
    // One transaction under the run lock: removals, claims and a second export queue up behind it
    const run = await lockRun(tx, id)
    if (run.status === 'exported') {
      if (!run.xmlEncrypted || !run.xmlSha256) throw fail(StatusCodes.GONE, 'The file was deleted after the retention period', { sha256: run.xmlSha256 })
      // The file holds every IBAN: who fetched it again is recorded too
      return {
        file: { filename: `${run.msgId}.xml`, xml: decrypt(run.xmlEncrypted), sha256: run.xmlSha256 },
        audit: { repeated: true, sha256: run.xmlSha256, msgId: run.msgId },
      }
    }
    if (run.status !== 'prenotified') throw fail(StatusCodes.CONFLICT, 'The prenotifications must be sent first')
    if (run.collectionDate <= today()) throw fail(StatusCodes.CONFLICT, 'The collection date has passed; cancel the run')

    const rows = await tx
      .select({ item: sepaRunItems, member: members })
      .from(sepaRunItems)
      .leftJoin(members, eq(members.id, sepaRunItems.memberId))
      .where(and(eq(sepaRunItems.runId, id), isNull(sepaRunItems.removedAt)))
      .orderBy(asc(sepaRunItems.id))
    if (rows.length === 0 || rows.some((r) => !r.item.prenotifiedAt)) throw fail(StatusCodes.CONFLICT, 'The prenotifications must be sent first')
    const early = addDays(run.collectionDate, -getConfig().sepa.prenotificationDays)
    if (rows.some((r) => berlinDay(r.item.prenotifiedAt as Date) > early)) {
      throw fail(StatusCodes.CONFLICT, 'A prenotification was sent too late for this collection date')
    }

    const flags = new Map((await tx.select().from(sepaMemberFlags)).map((f) => [f.memberId, f]))
    const recheck = rows
      .map(({ item, member }) => ({
        itemId: item.id,
        memberId: item.memberId,
        code: exportRecheck(
          member
            ? {
                ...toRunMember(member),
                minimisedAt: member.minimisedAt,
                invalidMandateSignedOn: flags.get(member.id)?.invalidMandateSignedOn ?? null,
                invalidIbanFingerprint: flags.get(member.id)?.invalidIbanFingerprint ?? null,
              }
            : null,
          item,
          run.collectionDate,
          fingerprint
        ),
      }))
      .filter((r) => r.code !== null)
    if (recheck.length > 0) throw fail(StatusCodes.CONFLICT, 'Members changed since the prenotification', { code: 'members_changed', problems: recheck })

    const input = runInput(
      { msgId: run.msgId, createdAt: new Date(), collectionDate: run.collectionDate },
      creditor(),
      rows.map(({ item, member }) => ({
        endToEndId: item.endToEndId,
        amountCents: item.amountCents,
        mandateId: item.mandateRef,
        mandateSignedOn: item.mandateSignedOn,
        debtor: debtorOf(toRunMember(member as MemberRow)),
        remittance: run.remittanceInfo,
      }))
    )
    const problems = validatePain008(input)
    if (problems.length > 0) {
      throw fail(StatusCodes.CONFLICT, 'The file is invalid', {
        code: 'invalid_file',
        problems: problems.map((p) => {
          const m = /^transactions\[(\d+)\]/.exec(p.path)
          const row = m ? rows[Number(m[1])] : undefined
          return { itemId: row?.item.id ?? null, memberId: row?.item.memberId ?? null, path: p.path.replace(/^transactions\[\d+\]\./, ''), code: p.code }
        }),
      })
    }
    const xml = buildPain008(input)
    const sha256 = createHash('sha256').update(xml).digest('hex')
    const count = rows.length
    const total = rows.reduce((n, r) => n + r.item.amountCents, 0)
    // The status flips only if the items still are exactly what went into the file
    const stored = await tx
      .update(sepaRuns)
      .set({ status: 'exported', exportedAt: new Date(), xmlSha256: sha256, xmlEncrypted: encrypt(xml) })
      .where(
        and(
          eq(sepaRuns.id, id),
          eq(sepaRuns.status, 'prenotified'),
          sql`(select count(*) from sepa_run_items where run_id = ${id} and removed_at is null) = ${count}`,
          sql`(select coalesce(sum(amount_cents), 0) from sepa_run_items where run_id = ${id} and removed_at is null) = ${total}`
        )
      )
      .returning({ id: sepaRuns.id })
    if (stored.length === 0) throw fail(StatusCodes.CONFLICT, 'The run changed during the export')
    return {
      file: { filename: `${run.msgId}.xml`, xml, sha256 },
      audit: { items: count, totalCents: total, sha256, msgId: run.msgId },
    }
  })
  useAuditLog().logSepaRun('SEPA_RUN_EXPORTED', id, done.audit, operatorUid)
  return done.file
}

export async function cancelRun(id: number, operatorUid: string) {
  const run = await getRunRow(id)
  if (run.status === 'cancelled') return getRun(id)
  if (run.status === 'exported') throw fail(StatusCodes.CONFLICT, 'An exported run cannot be cancelled')
  const done = await db
    .update(sepaRuns)
    .set({ status: 'cancelled' })
    .where(and(eq(sepaRuns.id, id), inArray(sepaRuns.status, ['draft', 'prenotified'])))
    .returning({ id: sepaRuns.id })
  if (done.length === 0) throw fail(StatusCodes.CONFLICT, 'The run changed in the meantime')
  useAuditLog().logSepaRun('SEPA_RUN_CANCELLED', id, { from: run.status }, operatorUid)
  return getRun(id)
}

/**
 * Daily (retention job, also at startup): releases claims and worker locks a
 * crashed process left behind, and deletes the stored XML 14 months after its
 * collection date (13 months to refund unauthorised debits, plus one); hash
 * and totals stay.
 */
export async function runSepaMaintenance(): Promise<{ claims: number; locks: number; xmlPurged: number }> {
  const claims = await db
    .update(sepaRunItems)
    .set({ prenotifyClaimedAt: null })
    .where(and(isNull(sepaRunItems.prenotifiedAt), lt(sepaRunItems.prenotifyClaimedAt, staleBefore(CLAIM_STALE_MS))))
    .returning({ id: sepaRunItems.id })
  const locks = await db
    .update(sepaRuns)
    .set({ prenotifyLockAt: null })
    .where(lt(sepaRuns.prenotifyLockAt, staleBefore(LOCK_STALE_MS)))
    .returning({ id: sepaRuns.id })
  const cutoff = new Date()
  cutoff.setMonth(cutoff.getMonth() - XML_RETENTION_MONTHS)
  const purged = await db
    .update(sepaRuns)
    .set({ xmlEncrypted: null })
    .where(and(isNotNull(sepaRuns.xmlEncrypted), lt(sepaRuns.collectionDate, cutoff.toISOString().slice(0, 10))))
    .returning({ id: sepaRuns.id })
  if (claims.length + locks.length + purged.length > 0) {
    logger.info('SEPA maintenance', { claims: claims.length, locks: locks.length, xmlPurged: purged.length })
  }
  return { claims: claims.length, locks: locks.length, xmlPurged: purged.length }
}

/**
 * SIGTERM: stop the workers between two mails, wait up to `waitMs` for them,
 * then give the runs back (lock and unsent claims), so a new process can resume.
 */
export async function stopPrenotifyWorkers(waitMs = 10_000): Promise<void> {
  stopping = true
  const ids = [...running.keys()]
  if (ids.length === 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([Promise.allSettled([...running.values()]), new Promise((r) => (timer = setTimeout(r, waitMs)))])
  clearTimeout(timer)
  await db
    .update(sepaRunItems)
    .set({ prenotifyClaimedAt: null })
    .where(and(inArray(sepaRunItems.runId, ids), isNull(sepaRunItems.prenotifiedAt)))
  await db.update(sepaRuns).set({ prenotifyLockAt: null }).where(inArray(sepaRuns.id, ids))
}

/** Tests only */
export function resetPrenotifyWorkers(): void {
  stopping = false
}

/**
 * At boot (one container, so every lock and claim left over belongs to a
 * process that is gone): hand them back and restart the workers of runs that
 * were being sent (lock set) or whose notices had started but are incomplete.
 */
export async function resumePrenotifications(delayMs = DEFAULT_MAIL_DELAY_MS): Promise<number[]> {
  const locked = await db
    .update(sepaRuns)
    .set({ prenotifyLockAt: null })
    .where(and(isNotNull(sepaRuns.prenotifyLockAt), inArray(sepaRuns.status, ['draft', 'prenotified'])))
    .returning({ id: sepaRuns.id })
  const started = await db
    .select({ id: sepaRuns.id })
    .from(sepaRuns)
    .where(
      and(
        eq(sepaRuns.status, 'draft'),
        sql`exists (select 1 from sepa_run_items i where i.run_id = ${sepaRuns.id} and i.removed_at is null and i.prenotified_at is not null)`,
        sql`exists (select 1 from sepa_run_items i where i.run_id = ${sepaRuns.id} and i.removed_at is null and i.prenotified_at is null)`
      )
    )
  const ids = [...new Set([...locked.map((r) => r.id), ...started.map((r) => r.id)])]
  if (ids.length === 0) return []
  await db
    .update(sepaRunItems)
    .set({ prenotifyClaimedAt: null })
    .where(and(inArray(sepaRunItems.runId, ids), isNull(sepaRunItems.prenotifiedAt)))
  for (const id of ids) {
    void processPrenotifications(id, 'system', delayMs).catch((err: unknown) =>
      logger.error('SEPA prenotification resume failed', { runId: id, err: String(err) })
    )
  }
  logger.info('Resumed SEPA prenotifications', { runs: ids })
  return ids
}
