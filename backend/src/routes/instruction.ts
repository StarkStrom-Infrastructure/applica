// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { Hono, type Context } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { StatusCodes } from 'http-status-codes'
import { getOperatorUid, isBoardMember, isInstructor, isPortalUser, requireBoard, requireFieldLeader, requireInstructor, requireAuth } from '../middleware/auth'
import { useAuditLog } from '../services/auditLog'
import * as service from '../services/instructionService'
import { generateInstructionRecordPdf } from '../services/pdfService'
import { requestLocale } from '../common/util'
import {
  AssignInstruction,
  CreateInstruction,
  OverviewQuery,
  PaperEntry,
  UpdateInstruction,
  UpdatePaperEntry,
} from '../models/instruction'

export const app = new Hono().basePath('/instructions')

const IdParam = zValidator('param', z.object({ id: z.coerce.number().int().positive() }))
const MemberParam = zValidator('param', z.object({ id: z.coerce.number().int().positive(), memberId: z.coerce.number().int().positive() }))

const FAILURES: Record<service.InstructionError['code'], 403 | 404 | 409> = {
  not_found: 404,
  not_applicable: 403,
  stale_version: 409,
  already_signed: 409,
  already_confirmed: 409,
  self_confirm: 403,
  inactive: 409,
  not_paper: 409,
}

/** Maps a refused action to its status; anything else is a 500 */
export function instructionFailure(c: Context, err: unknown): Response {
  if (err instanceof service.InstructionError) {
    return c.json({ code: err.code, message: err.message }, FAILURES[err.code])
  }
  throw err
}

/** GET /instructions/access - what the caller may do here (board, instructor); 200 for anybody logged in */
app.get('/access', requireAuth({ allowMember: true }), async (c) => {
  const uid = getOperatorUid(c)
  const isMemberOnly = (c.get('jwtPayload') as { role?: string } | undefined)?.role === 'member'
  const [board, instructor, portal] = await Promise.all([
    isBoardMember(uid).catch(() => false),
    isInstructor(uid).catch(() => false),
    isMemberOnly ? false : isPortalUser(uid).catch(() => false),
  ])
  // viewer: field leaders (area leads) and the board may read the overview
  return c.json({ board, instructor, viewer: portal })
})

// Instructors (and the board): the signatures waiting for confirmation
app.get('/confirmations', requireInstructor(), async (c) => c.json(await service.listPendingConfirmations()))

app.post('/confirmations/:id/confirm', requireInstructor(), IdParam, async (c) => {
  const uid = getOperatorUid(c)
  try {
    const { memberId, instructionId } = await service.confirmAcknowledgement(c.req.valid('param').id, uid)
    useAuditLog().logInstruction('INSTRUCTION_CONFIRMED', instructionId, { memberId }, uid)
    return c.json({ ok: true })
  } catch (err) {
    return instructionFailure(c, err)
  }
})

app.post('/confirmations/:id/reject', requireInstructor(), IdParam, async (c) => {
  const uid = getOperatorUid(c)
  try {
    const { memberId, instructionId } = await service.rejectAcknowledgement(c.req.valid('param').id)
    useAuditLog().logInstruction('INSTRUCTION_REJECTED', instructionId, { memberId }, uid)
    return c.json({ ok: true })
  } catch (err) {
    return instructionFailure(c, err)
  }
})

// Board only: management
app.get('/', requireBoard(), async (c) => c.json(await service.listInstructions()))

app.post('/', requireBoard(), zValidator('json', CreateInstruction), async (c) => {
  const row = await service.createInstruction(c.req.valid('json'))
  useAuditLog().logInstruction('INSTRUCTION_CREATED', row.id, { version: row.version }, getOperatorUid(c))
  return c.json(row, StatusCodes.CREATED)
})

// Read-only overview for field leaders (area leads) and the board: statuses and dates, no signatures
app.get('/overview', requireFieldLeader(), zValidator('query', OverviewQuery), async (c) => {
  const q = c.req.valid('query')
  const o = await service.overview({ missing: q.missing === 'true', instructionId: q.instructionId })
  // Record ids (for the PDF) only for the board
  if (!(await isBoardMember(getOperatorUid(c)).catch(() => false))) {
    for (const r of o.rows) for (const cell of Object.values(r.cells)) if (cell) cell.recordId = null
  }
  return c.json(o)
})

app.get('/overview.csv', requireFieldLeader(), zValidator('query', OverviewQuery), async (c) => {
  const q = c.req.valid('query')
  const csv = service.overviewCsv(await service.overview({ missing: q.missing === 'true', instructionId: q.instructionId }))
  return c.body(csv, StatusCodes.OK, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': 'attachment; filename="instructions.csv"',
  })
})

// Everything below: the board only
app.put('/:id', requireBoard(), IdParam, zValidator('json', UpdateInstruction), async (c) => {
  const result = await service.updateInstruction(c.req.valid('param').id, c.req.valid('json'))
  if (!result) return c.json({ message: 'Instruction not found' }, StatusCodes.NOT_FOUND)
  useAuditLog().logInstruction('INSTRUCTION_UPDATED', result.row.id, { version: result.row.version, changed: result.changed }, getOperatorUid(c))
  return c.json(result.row)
})

app.get('/:id/assignments', requireBoard(), IdParam, async (c) => c.json(await service.listAssignments(c.req.valid('param').id)))

app.post('/:id/assignments', requireBoard(), IdParam, zValidator('json', AssignInstruction), async (c) => {
  const { id } = c.req.valid('param')
  const { memberId } = c.req.valid('json')
  const uid = getOperatorUid(c)
  if (!(await service.assignInstruction(id, memberId, uid))) return c.json({ message: 'Instruction or member not found' }, StatusCodes.NOT_FOUND)
  useAuditLog().logInstruction('INSTRUCTION_ASSIGNED', id, { memberId }, uid)
  return c.json({ ok: true }, StatusCodes.CREATED)
})

app.delete('/:id/assignments/:memberId', requireBoard(), MemberParam, async (c) => {
  const { id, memberId } = c.req.valid('param')
  if (!(await service.unassignInstruction(id, memberId))) return c.json({ message: 'Assignment not found' }, StatusCodes.NOT_FOUND)
  useAuditLog().logInstruction('INSTRUCTION_UNASSIGNED', id, { memberId }, getOperatorUid(c))
  return c.json({ ok: true })
})

/** The signed record (signature included): board only, every download audited */
app.get('/records/:id/pdf', requireBoard(), IdParam, async (c) => {
  const { id } = c.req.valid('param')
  const { doc, memberId, instructionId } = await generateInstructionRecordPdf(id, requestLocale(c))
  useAuditLog().logInstruction('INSTRUCTION_RECORD_READ', instructionId, { memberId, recordId: id }, getOperatorUid(c))
  return c.body(doc, StatusCodes.OK, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="unterweisung-${id}.pdf"`,
  })
})

// Paper entries: the board records an instruction received on paper
app.get('/members/:id/paper', requireBoard(), IdParam, async (c) => c.json(await service.listPaperEntries(c.req.valid('param').id)))

app.post('/members/:id/paper', requireBoard(), IdParam, zValidator('json', PaperEntry), async (c) => {
  const uid = getOperatorUid(c)
  const input = c.req.valid('json')
  try {
    const { id, version } = await service.recordPaperEntry(c.req.valid('param').id, input, uid)
    useAuditLog().logInstruction('INSTRUCTION_PAPER_RECORDED', input.instructionId, { memberId: c.req.valid('param').id, version }, uid)
    return c.json({ id }, StatusCodes.CREATED)
  } catch (err) {
    return instructionFailure(c, err)
  }
})

app.put('/paper/:id', requireBoard(), IdParam, zValidator('json', UpdatePaperEntry), async (c) => {
  const uid = getOperatorUid(c)
  const input = c.req.valid('json')
  try {
    const { memberId, instructionId } = await service.updatePaperEntry(c.req.valid('param').id, input, uid)
    useAuditLog().logInstruction('INSTRUCTION_PAPER_UPDATED', instructionId, { memberId, changed: Object.keys(input) }, uid)
    return c.json({ ok: true })
  } catch (err) {
    return instructionFailure(c, err)
  }
})

app.delete('/paper/:id', requireBoard(), IdParam, async (c) => {
  const uid = getOperatorUid(c)
  try {
    const { memberId, instructionId } = await service.deletePaperEntry(c.req.valid('param').id)
    useAuditLog().logInstruction('INSTRUCTION_PAPER_DELETED', instructionId, { memberId }, uid)
    return c.json({ ok: true })
  } catch (err) {
    return instructionFailure(c, err)
  }
})
