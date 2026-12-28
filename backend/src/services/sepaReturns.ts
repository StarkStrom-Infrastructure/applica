// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Return debits (Rücklastschriften) of an exported SEPA run, entered by the board.
 *
 * - mark: item gets status 'returned' with a SEPA R-transaction reason code, the
 *   date the bank returned it and an optional bank fee (cents). In the same
 *   transaction the member's dunning case is opened or extended (item amount +
 *   fee; only a return case that was not written to yet is extended) and, for some codes, the member is flagged so the next run plan leaves
 *   them out until the mandate date or the IBAN changes.
 * - undo: up to UNDO_DAYS days after marking and while no notice for the case went out;
 *   takes the item out of the case (a case left without items is cancelled; a case the
 *   board already closed stays as it is) and recomputes the flags.
 * Nothing here stores or logs an IBAN or a name; the flag holds the keyed IBAN
 * fingerprint of the item. A camt.054 import is not part of this (later).
 */
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { StatusCodes } from 'http-status-codes'
import { db } from '../db/db'
import {
  dunningCases,
  members,
  sepaMemberFlags,
  sepaRunItems,
} from '../db/schema'
import { logger } from '../common/logger'
import { useAuditLog } from './auditLog'
import { addDays } from './sepa/targetCalendar'
import { berlinDay } from './sepaMandate'
import { fail, lockRun, type Tx } from './sepaRuns'

/** SEPA R-transaction reason codes the board can pick (ISO 20022 external return reasons for direct debits) */
export const RETURN_CODES = [
  'AC01', // account number incorrect
  'AC04', // account closed
  'AC06', // account blocked
  'AG01', // direct debit forbidden on this account
  'AM04', // insufficient funds
  'AM05', // duplicate collection
  'BE05', // creditor identifier incorrect
  'MD01', // no mandate
  'MD06', // refund request by the debtor (unauthorised)
  'MS02', // debtor refused (not specified)
  'MS03', // reason not specified by the agent
  'RC01', // bank identifier incorrect
  'SL01', // specific service of the debtor's bank
] as const
export type ReturnCode = (typeof RETURN_CODES)[number]

/** Mandate void: not in a run until the board records a new mandate date */
export const MANDATE_INVALID_CODES: readonly string[] = ['MD01', 'MD06']
/** Account unusable: not in a run until the IBAN changes */
export const IBAN_INVALID_CODES: readonly string[] = ['AC01', 'AC04', 'AC06']

/** Days from the return to the due date of a dunning case it opens */
export const RETURN_DUE_DAYS = 14
const DUNNING_LOCK_NAMESPACE = 7401 // same as dunningService: one writer per member

export type MarkReturned = {
  code: ReturnCode
  returnedOn: string
  feeCents?: number
}

type ItemRow = typeof sepaRunItems.$inferSelect

async function itemOf(tx: Tx, runId: number, itemId: number): Promise<ItemRow> {
  const [item] = await tx
    .select()
    .from(sepaRunItems)
    .where(and(eq(sepaRunItems.id, itemId), eq(sepaRunItems.runId, runId)))
    .for('update')
  if (!item) throw fail(StatusCodes.NOT_FOUND, 'SEPA run item not found')
  return item
}

/** Flags follow the returned items: the latest MD return voids its mandate date, the latest AC return its IBAN */
async function recomputeFlags(tx: Tx, memberId: number): Promise<void> {
  const returned = await tx
    .select()
    .from(sepaRunItems)
    .where(
      and(
        eq(sepaRunItems.memberId, memberId),
        eq(sepaRunItems.returnStatus, 'returned')
      )
    )
    .orderBy(desc(sepaRunItems.returnedAt), desc(sepaRunItems.id))
  const mandate = returned.find(
    (i) => i.returnCode && MANDATE_INVALID_CODES.includes(i.returnCode)
  )
  const iban = returned.find(
    (i) => i.returnCode && IBAN_INVALID_CODES.includes(i.returnCode)
  )
  // Items are created with the fingerprint of an IBAN every run candidate has; a null one cannot void anything
  if (iban && !iban.ibanFingerprint) logger.warn('AC return on an item without IBAN fingerprint, no iban_invalid flag', { memberId, itemId: iban.id })
  const values = {
    invalidMandateSignedOn: mandate?.mandateSignedOn ?? null,
    invalidIbanFingerprint: iban?.ibanFingerprint ?? null,
    updatedAt: new Date(),
  }
  await tx
    .insert(sepaMemberFlags)
    .values({ memberId, ...values })
    .onConflictDoUpdate({ target: sepaMemberFlags.memberId, set: values })
}

/**
 * Amount and fee of a return case are the sum of its linked items (the case has
 * no semester fee); a case without items left is cancelled. Not for noticed cases.
 */
async function syncReturnCase(tx: Tx, caseId: number, operatorUid: string): Promise<{ cancelled: boolean }> {
  const [sum] = await tx
    .select({
      count: sql<number>`count(*)::int`,
      amount: sql<number>`coalesce(sum(${sepaRunItems.amountCents} + coalesce(${sepaRunItems.returnFeeCents}, 0)), 0)::int`,
      fee: sql<number>`coalesce(sum(coalesce(${sepaRunItems.returnFeeCents}, 0)), 0)::int`,
    })
    .from(sepaRunItems)
    .where(eq(sepaRunItems.dunningCaseId, caseId))
  const { count, amount, fee } = sum as { count: number; amount: number; fee: number }
  if (count === 0) {
    await tx
      .update(dunningCases)
      .set({ status: 'cancelled', closedAt: new Date(), closedBy: operatorUid, updatedAt: new Date() })
      .where(eq(dunningCases.id, caseId))
    return { cancelled: true }
  }
  await tx
    .update(dunningCases)
    .set({ amountCents: amount, chargebackFeeCents: fee, semesterFeeCents: 0, updatedAt: new Date() })
    .where(eq(dunningCases.id, caseId))
  return { cancelled: false }
}

async function lockMember(tx: Tx, memberId: number): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(${DUNNING_LOCK_NAMESPACE}::int, ${memberId}::int)`
  )
}

export async function markReturned(
  runId: number,
  itemId: number,
  input: MarkReturned,
  operatorUid: string
) {
  const today = berlinDay(new Date())
  const fee = input.feeCents ?? 0
  const result = await db.transaction(async (tx) => {
    const run = await lockRun(tx, runId)
    if (run.status !== 'exported')
      throw fail(
        StatusCodes.CONFLICT,
        'Only an exported run has return debits',
        { code: 'not_exported' }
      )
    if (input.returnedOn > today)
      throw fail(
        StatusCodes.UNPROCESSABLE_ENTITY,
        'The return date is in the future',
        { code: 'return_date_future' }
      )
    if (input.returnedOn < run.collectionDate) {
      throw fail(
        StatusCodes.UNPROCESSABLE_ENTITY,
        'The return date is before the collection date',
        { code: 'return_date_before_collection' }
      )
    }
    const item = await itemOf(tx, runId, itemId)
    if (item.removedAt)
      throw fail(StatusCodes.CONFLICT, 'The item was not exported', {
        code: 'item_removed',
      })
    if (item.returnStatus)
      throw fail(
        StatusCodes.CONFLICT,
        'The item is already marked as returned',
        { code: 'already_returned' }
      )
    if (item.memberId === null)
      throw fail(StatusCodes.CONFLICT, 'The member no longer exists', {
        code: 'member_gone',
      })
    const memberId = item.memberId

    await lockMember(tx, memberId)
    // Extend only a return case the member has not been written to yet; anything else gets a case of its own
    const [open] = await tx
      .select()
      .from(dunningCases)
      .where(
        and(
          eq(dunningCases.memberId, memberId),
          eq(dunningCases.status, 'open'),
          eq(dunningCases.origin, 'sepa_return'),
          isNull(dunningCases.letterSnapshot)
        )
      )
      .orderBy(desc(dunningCases.id))
      .limit(1)
      .for('update')
    let caseId: number
    if (open) caseId = open.id
    else {
      const [member] = await tx.select().from(members).where(eq(members.id, memberId))
      const [created] = await tx
        .insert(dunningCases)
        .values({
          memberId,
          origin: 'sepa_return',
          semesters: [],
          semesterFeeCents: 0,
          chargebackFeeCents: fee,
          amountCents: item.amountCents + fee,
          dueDate: addDays(today, RETURN_DUE_DAYS),
          firstDueDate: addDays(today, RETURN_DUE_DAYS),
          recipientEmail: member?.emailPrivate?.trim() || member?.emailUniversity?.trim() || '',
          signerName: 'SEPA return',
        })
        .returning({ id: dunningCases.id })
      caseId = (created as { id: number }).id
    }

    await tx
      .update(sepaRunItems)
      .set({
        returnStatus: 'returned',
        returnCode: input.code,
        returnedOn: input.returnedOn,
        returnFeeCents: input.feeCents ?? null,
        returnedAt: new Date(),
        returnedBy: operatorUid,
        dunningCaseId: caseId,
      })
      .where(eq(sepaRunItems.id, itemId))
    await syncReturnCase(tx, caseId, operatorUid)
    await recomputeFlags(tx, memberId)
    return { memberId, caseId, extended: !!open }
  })
  useAuditLog().logSepaRun(
    'SEPA_ITEM_RETURNED',
    runId,
    {
      itemId,
      memberId: result.memberId,
      code: input.code,
      returnedOn: input.returnedOn,
      feeCents: fee,
      dunningCaseId: result.caseId,
      extended: result.extended,
    },
    operatorUid
  )
  return { dunningCaseId: result.caseId, extended: result.extended }
}

/** Days (Berlin) after marking within which a return can still be undone */
export const UNDO_DAYS = 7

export async function undoReturn(runId: number, itemId: number, operatorUid: string) {
  const today = berlinDay(new Date())
  const result = await db.transaction(async (tx) => {
    await lockRun(tx, runId)
    const item = await itemOf(tx, runId, itemId)
    if (item.returnStatus !== 'returned' || !item.returnedAt) throw fail(StatusCodes.CONFLICT, 'The item is not marked as returned', { code: 'not_returned' })
    if (berlinDay(item.returnedAt) < addDays(today, -UNDO_DAYS)) {
      throw fail(StatusCodes.CONFLICT, `A return can only be undone within ${UNDO_DAYS} days`, { code: 'undo_window_closed' })
    }
    if (item.memberId !== null) await lockMember(tx, item.memberId)
    let caseCancelled = false
    let caseLeftAlone = false
    const caseId = item.dunningCaseId
    if (caseId !== null) {
      const [row] = await tx.select().from(dunningCases).where(eq(dunningCases.id, caseId)).for('update')
      if (row?.status === 'open') {
        if (row.stage > 1 || row.letterSnapshot) throw fail(StatusCodes.CONFLICT, 'A notice for the dunning case was already sent', { code: 'case_noticed' })
      } else caseLeftAlone = true // closed by the board: item and flags revert, the case stays as it is
    }
    await tx
      .update(sepaRunItems)
      .set({ returnStatus: null, returnCode: null, returnedOn: null, returnFeeCents: null, returnedAt: null, returnedBy: null, dunningCaseId: null })
      .where(eq(sepaRunItems.id, itemId))
    if (caseId !== null && !caseLeftAlone) caseCancelled = (await syncReturnCase(tx, caseId, operatorUid)).cancelled
    if (item.memberId !== null) await recomputeFlags(tx, item.memberId)
    return { memberId: item.memberId, caseId, code: item.returnCode, caseCancelled, caseLeftAlone }
  })
  const audit = useAuditLog()
  audit.logSepaRun(
    'SEPA_RETURN_UNDONE',
    runId,
    { itemId, memberId: result.memberId, code: result.code, dunningCaseId: result.caseId, caseCancelled: result.caseCancelled, caseLeftAlone: result.caseLeftAlone },
    operatorUid
  )
  if (result.caseCancelled && result.caseId !== null) audit.logDunningStatusChanged(result.caseId, 'cancelled', operatorUid, 'SEPA return undone')
}
