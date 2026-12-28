// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { db } from '../db'
import {
  instructions,
  instructionFields,
  instructionAssignments,
  instructionAcknowledgements,
  members,
  memberFields,
} from '../db/schema'
import { activeMemberCondition } from './memberService'
import { isUniqueViolation } from '../db/errors'
import { toCsv } from './memberCsv'
import { instructionStatus, type InstructionStatus } from './instructionStatus'
import type { PaperEntryType, CreateInstructionType, SignInstructionType, UpdateInstructionType } from '../models/instruction'

/** A refused action; the route maps the code to a status */
export class InstructionError extends Error {
  constructor(
    public readonly code: 'not_found' | 'not_applicable' | 'stale_version' | 'already_signed' | 'self_confirm' | 'already_confirmed' | 'inactive' | 'not_paper',
    message: string
  ) {
    super(message)
  }
}

export type InstructionRow = typeof instructions.$inferSelect & { fieldIds: number[] }

export async function listInstructions(): Promise<InstructionRow[]> {
  const rows = await db.select().from(instructions).orderBy(asc(instructions.sortOrder), asc(instructions.name))
  const links = await db.select().from(instructionFields)
  return rows.map((r) => ({ ...r, fieldIds: links.filter((l) => l.instructionId === r.id).map((l) => l.fieldId) }))
}

async function setFields(tx: Pick<typeof db, 'delete' | 'insert'>, instructionId: number, fieldIds: number[]): Promise<void> {
  await tx.delete(instructionFields).where(eq(instructionFields.instructionId, instructionId))
  if (fieldIds.length > 0) {
    await tx.insert(instructionFields).values([...new Set(fieldIds)].map((fieldId) => ({ instructionId, fieldId })))
  }
}

export async function createInstruction(data: CreateInstructionType): Promise<InstructionRow> {
  const { fieldIds, ...values } = data
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(instructions).values(values).returning()
    if (!row) throw new Error('Insert returned no row')
    await setFields(tx, row.id, fieldIds ?? [])
    return { ...row, fieldIds: [...new Set(fieldIds ?? [])] }
  })
}

/**
 * Changes names/settings; bumpVersion raises the version so every signature is outdated.
 * Unconfirmed signatures of the old version are deleted with the bump (nobody can confirm them any more).
 */
export async function updateInstruction(id: number, data: UpdateInstructionType): Promise<{ row: InstructionRow; changed: string[] } | null> {
  const { fieldIds, bumpVersion, ...values } = data
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(instructions).where(eq(instructions.id, id)).for('update').limit(1)
    if (!current) return null
    const changed = Object.entries(values)
      .filter(([k, v]) => v !== undefined && (current as Record<string, unknown>)[k] !== v)
      .map(([k]) => k)
    if (bumpVersion) changed.push('version')
    const [row] = await tx
      .update(instructions)
      .set({ ...values, ...(bumpVersion ? { version: sql`${instructions.version} + 1` } : {}), updatedAt: new Date() })
      .where(eq(instructions.id, id))
      .returning()
    if (!row) return null
    if (bumpVersion) {
      await tx
        .delete(instructionAcknowledgements)
        .where(and(eq(instructionAcknowledgements.instructionId, id), isNull(instructionAcknowledgements.confirmedAt), sql`${instructionAcknowledgements.version} < ${row.version}`))
    }
    if (fieldIds) {
      await setFields(tx, id, fieldIds)
      changed.push('fieldIds')
    }
    const links = await tx.select().from(instructionFields).where(eq(instructionFields.instructionId, id))
    return { row: { ...row, fieldIds: links.map((l) => l.fieldId) }, changed }
  })
}

export async function assignInstruction(instructionId: number, memberId: number, operatorUid: string): Promise<boolean> {
  const [i] = await db.select({ id: instructions.id }).from(instructions).where(eq(instructions.id, instructionId)).limit(1)
  const [m] = await db.select({ id: members.id }).from(members).where(eq(members.id, memberId)).limit(1)
  if (!i || !m) return false
  await db.insert(instructionAssignments).values({ instructionId, memberId, assignedBy: operatorUid }).onConflictDoNothing()
  return true
}

export async function unassignInstruction(instructionId: number, memberId: number): Promise<boolean> {
  const removed = await db
    .delete(instructionAssignments)
    .where(and(eq(instructionAssignments.instructionId, instructionId), eq(instructionAssignments.memberId, memberId)))
    .returning()
  return removed.length > 0
}

export async function listAssignments(instructionId: number): Promise<{ memberId: number; firstName: string; lastName: string; assignedAt: Date }[]> {
  return db
    .select({ memberId: members.id, firstName: members.firstName, lastName: members.lastName, assignedAt: instructionAssignments.assignedAt })
    .from(instructionAssignments)
    .innerJoin(members, eq(members.id, instructionAssignments.memberId))
    .where(eq(instructionAssignments.instructionId, instructionId))
    .orderBy(asc(members.lastName), asc(members.firstName))
}

/** Active instructions that apply to a member: for everybody, via one of their fields, or assigned by hand */
export async function applicableInstructionIds(memberId: number): Promise<Set<number>> {
  const rows = await db
    .select({ id: instructions.id })
    .from(instructions)
    .where(
      and(
        eq(instructions.active, true),
        or(
          eq(instructions.appliesToAll, true),
          sql`${instructions.id} IN (
            SELECT ${instructionFields.instructionId} FROM ${instructionFields}
            INNER JOIN ${memberFields} ON ${memberFields.fieldId} = ${instructionFields.fieldId}
            WHERE ${memberFields.memberId} = ${memberId})`,
          sql`${instructions.id} IN (
            SELECT ${instructionAssignments.instructionId} FROM ${instructionAssignments}
            WHERE ${instructionAssignments.memberId} = ${memberId})`
        )
      )
    )
  return new Set(rows.map((r) => r.id))
}

export type OwnInstruction = {
  id: number
  name: string
  description: string
  version: number
  validityMonths: number | null
  status: InstructionStatus
  signedAt: Date | null
  confirmedAt: Date | null
  validUntil: Date | null
}

/** The member's applicable instructions with their status (never the signature) */
export async function listOwnInstructions(memberId: number, now = new Date()): Promise<OwnInstruction[]> {
  const ids = [...(await applicableInstructionIds(memberId))]
  if (ids.length === 0) return []
  const defs = await db.select().from(instructions).where(inArray(instructions.id, ids)).orderBy(asc(instructions.sortOrder), asc(instructions.name))
  const acks = await db
    .select({
      instructionId: instructionAcknowledgements.instructionId,
      version: instructionAcknowledgements.version,
      signedAt: instructionAcknowledgements.signedAt,
      confirmedAt: instructionAcknowledgements.confirmedAt,
      method: instructionAcknowledgements.method,
    })
    .from(instructionAcknowledgements)
    .where(and(eq(instructionAcknowledgements.memberId, memberId), inArray(instructionAcknowledgements.instructionId, ids)))
  return defs.map((d) => {
    const own = acks.filter((a) => a.instructionId === d.id)
    const s = instructionStatus(d, own, now)
    const latestSigned = own.filter((a) => a.version === d.version).sort((a, b) => b.signedAt.getTime() - a.signedAt.getTime())[0]
    return {
      id: d.id,
      name: d.name,
      description: d.description,
      version: d.version,
      validityMonths: d.validityMonths,
      status: s.status,
      signedAt: latestSigned?.signedAt ?? null,
      confirmedAt: s.confirmedAt,
      validUntil: s.validUntil,
    }
  })
}

/** The member signs one applicable instruction; it counts once confirmed */
export async function signInstruction(memberId: number, instructionId: number, input: SignInstructionType): Promise<{ id: number; version: number }> {
  const [def] = await db.select().from(instructions).where(eq(instructions.id, instructionId)).limit(1)
  if (!def) throw new InstructionError('not_found', 'Instruction not found')
  if (!def.active || !(await applicableInstructionIds(memberId)).has(instructionId)) {
    throw new InstructionError('not_applicable', 'This instruction does not apply to you')
  }
  if (input.version !== def.version) throw new InstructionError('stale_version', 'The instruction changed, please read it again')

  const { status } = (await listOwnInstructions(memberId)).find((i) => i.id === instructionId) ?? { status: 'open' as const }
  if (status === 'signed' || status === 'done') throw new InstructionError('already_signed', 'Already signed or valid')

  try {
    return await db.transaction(async (tx) => {
      // FOR SHARE waits for a running bump (FOR UPDATE), so no old-version signature slips in after its delete
      const [locked] = await tx.select({ version: instructions.version }).from(instructions).where(eq(instructions.id, instructionId)).for('share').limit(1)
      if (locked?.version !== def.version) throw new InstructionError('stale_version', 'The instruction changed, please read it again')
      const [row] = await tx
        .insert(instructionAcknowledgements)
        .values({ memberId, instructionId, version: def.version, signaturePng: input.signaturePng, signedPlace: input.signedPlace })
        .returning({ id: instructionAcknowledgements.id })
      if (!row) throw new Error('Insert returned no row')
      return { id: row.id, version: def.version }
    })
  } catch (err) {
    if (err instanceof InstructionError) throw err
    // The partial unique index: a pending signature of this version exists already
    if (isUniqueViolation(err)) {
      throw new InstructionError('already_signed', 'Already signed')
    }
    throw err
  }
}

/** Noon UTC of the paper day: the same calendar day in every time zone */
const paperDay = (day: string): Date => new Date(`${day}T12:00:00Z`)

/**
 * The board records an instruction received on paper. Stored like a confirmed
 * signature (current version, confirmed by the board user at once), without an image.
 */
export async function recordPaperEntry(memberId: number, input: PaperEntryType, operatorUid: string): Promise<{ id: number; version: number }> {
  const [def] = await db.select().from(instructions).where(eq(instructions.id, input.instructionId)).limit(1)
  const [m] = await db.select({ id: members.id }).from(members).where(eq(members.id, memberId)).limit(1)
  if (!def || !m) throw new InstructionError('not_found', 'Instruction or member not found')
  const [row] = await db
    .insert(instructionAcknowledgements)
    .values({
      memberId,
      instructionId: def.id,
      version: def.version,
      method: 'paper',
      signedAt: paperDay(input.receivedOn),
      confirmedBy: operatorUid,
      confirmedAt: new Date(),
      recordedBy: operatorUid,
      note: input.note ?? null,
    })
    .returning({ id: instructionAcknowledgements.id })
  if (!row) throw new Error('Insert returned no row')
  return { id: row.id, version: def.version }
}

async function paperEntry(id: number): Promise<{ id: number; memberId: number; instructionId: number }> {
  const [row] = await db
    .select({ id: instructionAcknowledgements.id, memberId: instructionAcknowledgements.memberId, instructionId: instructionAcknowledgements.instructionId, method: instructionAcknowledgements.method })
    .from(instructionAcknowledgements)
    .where(eq(instructionAcknowledgements.id, id))
    .limit(1)
  if (!row) throw new InstructionError('not_found', 'Entry not found')
  if (row.method !== 'paper') throw new InstructionError('not_paper', 'Only paper entries can be corrected or deleted')
  return row
}

export async function updatePaperEntry(id: number, input: { receivedOn?: string; note?: string | null }, operatorUid: string): Promise<{ memberId: number; instructionId: number }> {
  const row = await paperEntry(id)
  await db
    .update(instructionAcknowledgements)
    .set({
      ...(input.receivedOn ? { signedAt: paperDay(input.receivedOn) } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
      recordedBy: operatorUid,
    })
    .where(eq(instructionAcknowledgements.id, id))
  return row
}

export async function deletePaperEntry(id: number): Promise<{ memberId: number; instructionId: number }> {
  const row = await paperEntry(id)
  await db.delete(instructionAcknowledgements).where(eq(instructionAcknowledgements.id, id))
  return row
}

/** Paper entries of one member, for the board's member view */
export async function listPaperEntries(memberId: number) {
  return db
    .select({
      id: instructionAcknowledgements.id,
      instructionId: instructionAcknowledgements.instructionId,
      instructionName: instructions.name,
      version: instructionAcknowledgements.version,
      receivedOn: instructionAcknowledgements.signedAt,
      note: instructionAcknowledgements.note,
      recordedBy: instructionAcknowledgements.recordedBy,
    })
    .from(instructionAcknowledgements)
    .innerJoin(instructions, eq(instructions.id, instructionAcknowledgements.instructionId))
    .where(and(eq(instructionAcknowledgements.memberId, memberId), eq(instructionAcknowledgements.method, 'paper')))
    .orderBy(asc(instructionAcknowledgements.signedAt))
}

export type PendingConfirmation = {
  id: number
  memberId: number
  firstName: string
  lastName: string
  membershipNumber: string | null
  instructionId: number
  instructionName: string
  version: number
  signedPlace: string | null
  signedAt: Date
}

/** Signed under the current version, not confirmed yet (no signature images here) */
export async function listPendingConfirmations(): Promise<PendingConfirmation[]> {
  return db
    .select({
      id: instructionAcknowledgements.id,
      memberId: members.id,
      firstName: members.firstName,
      lastName: members.lastName,
      membershipNumber: members.membershipNumber,
      instructionId: instructions.id,
      instructionName: instructions.name,
      version: instructionAcknowledgements.version,
      signedPlace: instructionAcknowledgements.signedPlace,
      signedAt: instructionAcknowledgements.signedAt,
    })
    .from(instructionAcknowledgements)
    .innerJoin(members, eq(members.id, instructionAcknowledgements.memberId))
    .innerJoin(instructions, eq(instructions.id, instructionAcknowledgements.instructionId))
    .where(and(isNull(instructionAcknowledgements.confirmedAt), eq(instructionAcknowledgements.method, 'signature'), sql`${instructionAcknowledgements.version} = ${instructions.version}`))
    .orderBy(asc(instructionAcknowledgements.signedAt))
}

/** An unconfirmed signature of the instruction's current version */
async function pendingAck(id: number): Promise<{ id: number; memberId: number; instructionId: number; ldapUid: string | null; version: number }> {
  const [row] = await db
    .select({
      id: instructionAcknowledgements.id,
      memberId: instructionAcknowledgements.memberId,
      instructionId: instructionAcknowledgements.instructionId,
      ldapUid: members.ldapUid,
      version: instructionAcknowledgements.version,
      currentVersion: instructions.version,
      confirmedAt: instructionAcknowledgements.confirmedAt,
    })
    .from(instructionAcknowledgements)
    .innerJoin(members, eq(members.id, instructionAcknowledgements.memberId))
    .innerJoin(instructions, eq(instructions.id, instructionAcknowledgements.instructionId))
    .where(eq(instructionAcknowledgements.id, id))
    .limit(1)
  if (!row) throw new InstructionError('not_found', 'Signature not found')
  if (row.confirmedAt) throw new InstructionError('already_confirmed', 'Already confirmed')
  if (row.version !== row.currentVersion) throw new InstructionError('stale_version', 'The instruction has a newer version')
  return { id: row.id, memberId: row.memberId, instructionId: row.instructionId, ldapUid: row.ldapUid, version: row.version }
}

/** Still unconfirmed and still the current version, checked in the same statement as the write */
const stillPending = (id: number, version: number) =>
  and(
    eq(instructionAcknowledgements.id, id),
    isNull(instructionAcknowledgements.confirmedAt),
    eq(instructionAcknowledgements.version, version),
    sql`${instructionAcknowledgements.version} = (SELECT ${instructions.version} FROM ${instructions} WHERE ${instructions.id} = ${instructionAcknowledgements.instructionId})`
  )

/** An instructor confirms that the instruction took place; nobody confirms their own signature */
export async function confirmAcknowledgement(id: number, operatorUid: string): Promise<{ memberId: number; instructionId: number }> {
  const row = await pendingAck(id)
  if (row.ldapUid && row.ldapUid.toLowerCase() === operatorUid.toLowerCase()) {
    throw new InstructionError('self_confirm', 'You cannot confirm your own signature')
  }
  const updated = await db
    .update(instructionAcknowledgements)
    .set({ confirmedBy: operatorUid, confirmedAt: new Date() })
    .where(stillPending(id, row.version))
    .returning({ id: instructionAcknowledgements.id })
  if (updated.length === 0) throw new InstructionError('already_confirmed', 'Already confirmed or outdated')
  return { memberId: row.memberId, instructionId: row.instructionId }
}

/** Rejecting deletes the unconfirmed signature (data minimisation); the member signs again */
export async function rejectAcknowledgement(id: number): Promise<{ memberId: number; instructionId: number }> {
  const row = await pendingAck(id)
  const removed = await db.delete(instructionAcknowledgements).where(stillPending(id, row.version)).returning({ id: instructionAcknowledgements.id })
  if (removed.length === 0) throw new InstructionError('already_confirmed', 'Already confirmed or outdated')
  return { memberId: row.memberId, instructionId: row.instructionId }
}

export type OverviewCell = { status: InstructionStatus; validUntil: Date | null; confirmedAt: Date | null; recordId: number | null }
export type Overview = {
  instructions: { id: number; name: string; version: number }[]
  rows: { memberId: number; firstName: string; lastName: string; membershipNumber: string | null; cells: Record<number, OverviewCell | null> }[]
}

/** Active members x active instructions; null = does not apply; missing = only members with something not done */
export async function overview(opts: { missing?: boolean; instructionId?: number } = {}, now = new Date()): Promise<Overview> {
  const defs = (await db.select().from(instructions).where(eq(instructions.active, true)).orderBy(asc(instructions.sortOrder), asc(instructions.name))).filter(
    (d) => !opts.instructionId || d.id === opts.instructionId
  )
  const ms = await db
    .select({ id: members.id, firstName: members.firstName, lastName: members.lastName, membershipNumber: members.membershipNumber })
    .from(members)
    .where(activeMemberCondition())
    .orderBy(asc(members.lastName), asc(members.firstName))
  const [mf, inf, asg, acks] = await Promise.all([
    db.select().from(memberFields),
    db.select().from(instructionFields),
    db.select().from(instructionAssignments),
    db
      .select({
        id: instructionAcknowledgements.id,
        memberId: instructionAcknowledgements.memberId,
        instructionId: instructionAcknowledgements.instructionId,
        version: instructionAcknowledgements.version,
        signedAt: instructionAcknowledgements.signedAt,
        confirmedAt: instructionAcknowledgements.confirmedAt,
        method: instructionAcknowledgements.method,
      })
      .from(instructionAcknowledgements),
  ])
  const fieldsOf = new Map<number, Set<number>>()
  for (const l of mf) fieldsOf.set(l.memberId, (fieldsOf.get(l.memberId) ?? new Set()).add(l.fieldId))
  const rows: Overview['rows'] = []
  for (const m of ms) {
    const cells: Record<number, OverviewCell | null> = {}
    for (const d of defs) {
      const applies =
        d.appliesToAll ||
        asg.some((a) => a.memberId === m.id && a.instructionId === d.id) ||
        inf.some((l) => l.instructionId === d.id && fieldsOf.get(m.id)?.has(l.fieldId))
      cells[d.id] = applies
        ? instructionStatus(d, acks.filter((a) => a.memberId === m.id && a.instructionId === d.id), now)
        : null
    }
    const cellList = Object.values(cells)
    if (cellList.every((c) => c === null)) continue
    if (opts.missing && !cellList.some((c) => c && c.status !== 'done')) continue
    rows.push({ memberId: m.id, firstName: m.firstName, lastName: m.lastName, membershipNumber: m.membershipNumber, cells })
  }
  return { instructions: defs.map((d) => ({ id: d.id, name: d.name, version: d.version })), rows }
}

/** CSV of the matrix; status words are the English keys, dates ISO */
export function overviewCsv(o: Overview): string {
  const day = (d: Date | null): string => (d ? d.toISOString().slice(0, 10) : '')
  const header = ['membershipNumber', 'lastName', 'firstName', ...o.instructions.flatMap((i) => [`${i.name} (status)`, `${i.name} (valid until)`])]
  const body = o.rows.map((r) => [
    r.membershipNumber ?? '',
    r.lastName,
    r.firstName,
    ...o.instructions.flatMap((i) => {
      const c = r.cells[i.id]
      return c ? [c.status, day(c.validUntil)] : ['n/a', '']
    }),
  ])
  return toCsv([header, ...body])
}

/** The signed record for the PDF: board only, the signature included */
export async function getAcknowledgementRecord(id: number) {
  const [row] = await db
    .select({
      id: instructionAcknowledgements.id,
      memberId: instructionAcknowledgements.memberId,
      instructionId: instructionAcknowledgements.instructionId,
      version: instructionAcknowledgements.version,
      signaturePng: instructionAcknowledgements.signaturePng,
      signedPlace: instructionAcknowledgements.signedPlace,
      signedAt: instructionAcknowledgements.signedAt,
      method: instructionAcknowledgements.method,
      note: instructionAcknowledgements.note,
      confirmedBy: instructionAcknowledgements.confirmedBy,
      confirmedAt: instructionAcknowledgements.confirmedAt,
      firstName: members.firstName,
      lastName: members.lastName,
      membershipNumber: members.membershipNumber,
      instructionName: instructions.name,
      description: instructions.description,
    })
    .from(instructionAcknowledgements)
    .innerJoin(members, eq(members.id, instructionAcknowledgements.memberId))
    .innerJoin(instructions, eq(instructions.id, instructionAcknowledgements.instructionId))
    .where(eq(instructionAcknowledgements.id, id))
    .limit(1)
  return row ?? null
}
