// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { Hono } from 'hono'
import type { Context } from 'hono'
import { StatusCodes } from 'http-status-codes'
import { zValidator } from '@hono/zod-validator'
import { getOperatorUid, requireMember, signedInUid } from '../middleware/auth'
import { findOwnRow, getOwnMember, updateOwnMember, setOwnPublicationConsent, PublicationTextMissingError } from '../services/memberService'
import { useAuditLog } from '../services/auditLog'
import { UpdateOwnMember, OwnPublicationConsent } from '../models/member'
import { currentLegalTexts } from '../common/declarations'
import * as instructionService from '../services/instructionService'
import { instructionFailure } from './instruction'
import { SignInstruction } from '../models/instruction'
import { HTTPException } from 'hono/http-exception'

export const app = new Hono().basePath('/me')

// Club members (and portal users) see only their own record. Mounted before
// the field-leader routes in index.ts; requireMember re-checks the LDAP
// member group on every request. The record is always found through the
// token's uid, no route here takes a member id.
app.use('*', requireMember())

const NO_TEXT = 'The club has no photo/video/social media text in its current legal texts, so consent cannot be given here'

/** The answer for the lookup states that are not a record, null for a record */
function lookupFailure(c: Context, member: unknown): Response | null {
  if (member === 'ambiguous') {
    return c.json(
      {
        code: 'member_ambiguous',
        message: 'Your account matches more than one membership record. Please contact the board.',
      },
      StatusCodes.CONFLICT
    )
  }
  if (member === 'mismatch') {
    return c.json(
      {
        code: 'member_link_changed',
        message: 'The login account behind your membership record has changed. Please contact the board.',
      },
      StatusCodes.CONFLICT
    )
  }
  if (!member) {
    return c.json(
      {
        code: 'member_not_linked',
        message: 'No membership record is linked to this account. Please ask the board to link it.',
      },
      StatusCodes.NOT_FOUND
    )
  }
  return null
}

/**
 * GET /me - the caller's own record, found only by members.ldapUid == the
 * token's uid (never by e-mail). 404 without a record, or 200 null with ?optional=true.
 */
app.get('/', async (c) => {
  const member = await getOwnMember(getOperatorUid(c))
  // ?optional=true: the header only asks whether there is a record (board users have none)
  if (!member && c.req.query('optional') === 'true') return c.json(null, StatusCodes.OK)
  return lookupFailure(c, member) ?? c.json(member, StatusCodes.OK)
})

/**
 * PATCH /me - the member changes harmless fields of their own record
 * (address, phone, emergency contact). Anything else is a 400: the schema is
 * strict. Mail, name, membership and bank data are the board's.
 */
app.patch('/', zValidator('json', UpdateOwnMember), async (c) => {
  const uid = getOperatorUid(c)
  const result = await updateOwnMember(uid, c.req.valid('json'), signedInUid(c))
  const failure = lookupFailure(c, result)
  if (failure) return failure
  const { member, changed, id } = result as Exclude<typeof result, null | string>
  // Field names only: the values are personal data
  if (changed.length > 0) useAuditLog().logMemberSelfUpdated(id, changed, uid)
  return c.json(member, StatusCodes.OK)
})

/**
 * GET /me/consent/publication/text - the photo/video/social media text of
 * the current legal-text version (the one the application form shows).
 */
app.get('/consent/publication/text', (c) => {
  const texts = currentLegalTexts()
  const item = texts.items.publication
  if (!item) throw new HTTPException(StatusCodes.CONFLICT, { message: NO_TEXT })
  const { title, body, confirmation } = item
  return c.json({ version: texts.version, title, body, confirmation }, StatusCodes.OK)
})

/** PUT /me/consent/publication - give (true) or withdraw (false) the consent */
app.put('/consent/publication', zValidator('json', OwnPublicationConsent), async (c) => {
  const uid = getOperatorUid(c)
  const { given } = c.req.valid('json')
  let result
  try {
    result = await setOwnPublicationConsent(uid, given)
  } catch (err) {
    if (err instanceof PublicationTextMissingError) throw new HTTPException(StatusCodes.CONFLICT, { message: NO_TEXT })
    throw err
  }
  const failure = lookupFailure(c, result)
  if (failure) return failure
  const { member, id, version, unchanged } = result as Exclude<typeof result, null | string>
  if (unchanged) return c.json(member, StatusCodes.OK)
  useAuditLog().logPublicationConsentChanged(id, given, version, uid)
  return c.json(member, StatusCodes.OK)
})

/** GET /me/instructions - the instructions that apply to the caller, with their status */
app.get('/instructions', async (c) => {
  const row = await findOwnRow(getOperatorUid(c))
  if (!row || typeof row === 'string') return lookupFailure(c, row)!
  return c.json(await instructionService.listOwnInstructions(row.id), StatusCodes.OK)
})

/** POST /me/instructions/:id/sign - sign like the application: signature pad PNG and place; counts once confirmed */
app.post('/instructions/:id/sign', zValidator('json', SignInstruction), async (c) => {
  const uid = getOperatorUid(c)
  const row = await findOwnRow(uid)
  if (!row || typeof row === 'string') return lookupFailure(c, row)!
  const instructionId = Number(c.req.param('id'))
  if (!Number.isInteger(instructionId) || instructionId <= 0) return c.json({ message: 'Invalid id' }, StatusCodes.BAD_REQUEST)
  try {
    const { version } = await instructionService.signInstruction(row.id, instructionId, c.req.valid('json'))
    useAuditLog().logInstruction('INSTRUCTION_SIGNED', instructionId, { memberId: row.id, version }, uid)
    return c.json({ ok: true }, StatusCodes.CREATED)
  } catch (err) {
    return instructionFailure(c, err)
  }
})
