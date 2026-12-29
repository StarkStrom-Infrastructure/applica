// SPDX-FileCopyrightText: 2025-2026 GoliathLabs and contributors <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-only
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { StatusCodes } from 'http-status-codes'
import { requireFieldLeader, getOperatorUid, signedInUid, isBoardMember } from '../middleware/auth'
import { assertLdapTargetAllowed, assertOperatorIsBoard, isLdapTargetAllowed } from '../services/ldapGuard'
import { useAuditLog } from '../services/auditLog'
import * as memberService from '../services/memberService'
import * as pdfService from '../services/pdfService'
import * as ldapUserService from '../services/ldapUserService'
import { proposeLdapLinks, bulkLinkMembers } from '../services/ldapMatcher'
import { autoLinkTarget } from '../services/ldapMatchScore'
import {
  InsertMember,
  InsertMemberImport,
  UpdateMember,
  MemberFilter,
  DeleteMember,
} from '../models/member'
import { LdapUserFilterSchema } from '../models/ldapUser'
import { withLdap } from '../withLdap'
import { z } from 'zod'
import { isUniqueViolation } from '../db/errors'
import { HTTPException } from 'hono/http-exception'
import { logger } from '../common/logger'
import { app as memberImport } from './memberImport'
import { validationErrorResponse, validationIssues } from '../common/validation'

export const app = new Hono()

/**
 * Field leaders may not point a member at a leader/board account or outside the
 * people tree (a mail sync or delete would then hit that account); the board may.
 * `boardOnly` is for deleting the LDAP user together with the member.
 */
async function guardLdapUid(uid: string, operatorUid: string, boardOnly = false): Promise<void> {
  return await withLdap(async (client) => {
    await assertLdapTargetAllowed(client, uid, operatorUid, { boardOnly })
  })
}

/**
 * The account a record is linked to now is guarded like a new one: a leader may
 * not take a leader or board account off its record. A link to an account that
 * is gone may always be removed.
 */
async function guardCurrentLink(uid: string | null | undefined, operatorUid: string): Promise<void> {
  if (!uid) return
  try {
    await guardLdapUid(uid, operatorUid)
  } catch (err) {
    if (!(err instanceof HTTPException && err.status === StatusCodes.NOT_FOUND)) throw err
  }
}

// Protect all routes - requires authentication and current field-leader
// group membership (re-checked per request, matching /ldap/users/*)
app.use('/*', requireFieldLeader())

// CSV import (board only): before the /members/:id routes
app.route('/members/import', memberImport)

/** Request field -> the field of the stored (masked) member that shows it is set */
const BANK_FIELDS = { iban: 'ibanMasked', bic: 'bic', accountHolder: 'accountHolder' } as const

/**
 * Bank details are set, changed and removed by the board only. A leader may
 * send the form back with bank fields left out, unchanged (accountHolder, bic)
 * or empty where nothing is stored. Switching to transfer is a change while
 * bank details are stored.
 */
function bankFieldsTouched(data: Record<string, unknown>, current?: Record<string, unknown> | null): boolean {
  // Switching to transfer deletes whatever is stored (memberService)
  if (data['paymentMethod'] === 'transfer' && Object.values(BANK_FIELDS).some((key) => current?.[key])) return true
  return Object.entries(BANK_FIELDS).some(([key, storedKey]) => {
    const value = data[key]
    if (value === undefined) return false
    if (value === null || value === '') return Boolean(current?.[storedKey])
    return !current || current[key] !== value
  })
}

async function assertBankAccess(data: Record<string, unknown>, operatorUid: string, current?: Record<string, unknown> | null): Promise<void> {
  if (bankFieldsTouched(data, current) && !(await isBoardMember(operatorUid))) {
    throw new HTTPException(StatusCodes.FORBIDDEN, { message: 'Only the board can set or change bank details' })
  }
}

/** The mandate signature date is the board's to set or correct; a leader's form may send it back unchanged */
async function assertMandateAccess(
  data: { sepaMandateSignedOn?: string | null },
  operatorUid: string,
  current?: { sepaMandateSignedOn?: string | null } | null
): Promise<void> {
  if (data.sepaMandateSignedOn === undefined || data.sepaMandateSignedOn === (current?.sepaMandateSignedOn ?? null)) return
  if (!(await isBoardMember(operatorUid))) {
    throw new HTTPException(StatusCodes.FORBIDDEN, { message: 'Only the board can set or change the SEPA mandate date' })
  }
}

/** Field leaders see the account holder masked like the IBAN (the board sees it as is) */
async function forOperator<T extends { accountHolder?: string | null } | Array<{ accountHolder?: string | null }>>(
  operatorUid: string,
  data: T
): Promise<T> {
  if (await isBoardMember(operatorUid)) return data
  const mask = <M extends { accountHolder?: string | null }>(m: M): M =>
    m.accountHolder ? { ...m, accountHolder: maskValue(m.accountHolder) } : m
  return (Array.isArray(data) ? data.map(mask) : mask(data)) as T
}

function maskValue(value: string): string {
  return value.length <= 2 ? '*'.repeat(value.length) : `${value.slice(0, 2)}***`
}

type SupportedLocale = 'en' | 'de'

// Selects which language backend-generated documents (termination PDF) are
// rendered in - defaults to 'de' so any caller that doesn't send the header
// (e.g. scripts) keeps today's German-only behavior. Mails, the welcome mail
// included, are always German and English and ignore it.
function getRequestLocale(c: { req: { header: (name: string) => string | undefined } }): SupportedLocale {
  return c.req.header('x-locale') === 'en' ? 'en' : 'de'
}

/**
 * Hook for the member create/update validators: logs which fields were refused
 * (never their values, they are personal data) and answers with the field paths, so the form can
 * show each error at its field
 */
function memberValidationHook(action: 'create' | 'update') {
  return (
    result: { success: boolean; error?: unknown; data?: unknown },
    c: Parameters<typeof validationErrorResponse>[0]
  ): Response | undefined => {
    if (result.success) {
      return undefined
    }

    logger.warn(`Member ${action} validation failed`, {
      requestId: (c as any).get?.('requestId') || 'unknown',
      method: c.req.method,
      url: c.req.url,
      issues: validationIssues(result.error),
      fields: Object.keys((result.data as object | undefined) ?? {}),
    })

    return validationErrorResponse(c, result.error)
  }
}

/**
 * GET /members - Get all members with optional filtering
 */
app.get('/members', zValidator('query', MemberFilter), async (c) => {
  const filter = c.req.valid('query')
  const members = await memberService.getMembers(filter)
  return c.json(await forOperator(getOperatorUid(c), members), StatusCodes.OK)
})

/**
 * GET /members/stats - Get member statistics
 */
app.get('/members/stats', async (c) => {
  const activeCount = await memberService.getActiveMembersCount()
  return c.json({ activeMembers: activeCount }, StatusCodes.OK)
})

/**
 * GET /members/next-number - Get next membership number
 */
app.get('/members/next-number', async (c) => {
  const nextNumber = await memberService.getNextMembershipNumber()
  return c.json({ nextMembershipNumber: nextNumber }, StatusCodes.OK)
})

/**
 * GET /members/propose-ldap-links - Propose LDAP user links for all unlinked members
 */
app.get('/members/propose-ldap-links', async (c) => {
  try {
    return await withLdap(async (client) => {
      // Get all members without LDAP links
      const unlinkedMembers = await memberService.getMembers({ limit: 5000 })
      const membersWithoutLdap = unlinkedMembers.filter((m) => !m.ldapUid)
    
      if (membersWithoutLdap.length === 0) {
        return c.json({ proposals: [] }, StatusCodes.OK)
      }
    
      // Never propose a uid that already belongs to a member record
      const takenUids = new Set(unlinkedMembers.map((m) => m.ldapUid).filter((u): u is string => !!u))
      const operatorUid = getOperatorUid(c)
      const proposals = []
      for (const p of await proposeLdapLinks(client, membersWithoutLdap)) {
        const uid = p.proposedUser?.uid
        if (uid && takenUids.has(uid)) {
          proposals.push({ ...p, proposedUser: null, isUnmatched: true, reason: 'LDAP user is already linked to another member' })
        } else if (uid && !(await isLdapTargetAllowed(client, uid, operatorUid))) {
          proposals.push({ ...p, proposedUser: null, isUnmatched: true, reason: 'LDAP user cannot be linked by this operator' })
        } else {
          proposals.push(p)
        }
      }
      return c.json({ proposals }, StatusCodes.OK)
    })
  } catch (err) {
    logger.error('Failed to propose LDAP links', { err: String(err) })
    return c.json({ error: 'Failed to propose LDAP links' }, StatusCodes.INTERNAL_SERVER_ERROR)
  }
})

/**
 * GET /members/:id - Get a single member by ID
 */
app.get('/members/:id', zValidator('param', z.object({ id: z.coerce.number() })), async (c) => {
  const { id } = c.req.valid('param')
  const member = await memberService.getMemberById(id)

  if (!member) {
    return c.json({ message: 'Member not found' }, StatusCodes.NOT_FOUND)
  }

  return c.json(await forOperator(getOperatorUid(c), member), StatusCodes.OK)
})

/**
 * GET /members/by-ldap/:uid - Get member linked to LDAP UID
 */
app.get('/members/by-ldap/:uid', zValidator('param', z.object({ uid: z.string().min(1) })), async (c) => {
  const { uid } = c.req.valid('param')
  const member = await memberService.getMemberByLdapUid(uid)

  if (!member) {
    return c.json({ message: 'Member not found' }, StatusCodes.NOT_FOUND)
  }

  return c.json(await forOperator(getOperatorUid(c), member), StatusCodes.OK)
})

/**
 * POST /members - Create a new member
 */
app.post('/members', zValidator('json', InsertMember, memberValidationHook('create')), async (c) => {
  const data = c.req.valid('json')
  await assertBankAccess(data, getOperatorUid(c))
  await assertMandateAccess(data, getOperatorUid(c))
  if (data.ldapUid) await guardLdapUid(data.ldapUid, getOperatorUid(c))
  const member = await memberService.createMember(data, getRequestLocale(c))
  
  // Log member creation for audit trail
  const { logMemberCreated, logLdapUserCreated, logMemberLdapLinked } = useAuditLog()
  const operatorUid = getOperatorUid(c)
  logMemberCreated(member.id, member.membershipNumber || '', operatorUid)
  
  // Log automatic LDAP user creation and linking if it happened
  if (member.ldapUid) {
    logLdapUserCreated(member.ldapUid, operatorUid)
    logMemberLdapLinked(member.id, member.ldapUid, operatorUid)
  }
  
  return c.json(member, StatusCodes.CREATED)
})

/**
 * POST /members/import - Bulk import of already parsed rows (JSON).
 * Superseded by the CSV dry run + commit under /members/import/* (board UI);
 * kept for the e2e seeding of legacy rows (invalid phone) the new import refuses.
 * Board-only through the middleware of the sub-app mounted at this path.
 */
app.post(
  '/members/import',
  zValidator('json', z.object({ 
    members: z.array(InsertMemberImport).max(memberService.MAX_IMPORT_ROWS),
    autoLinkLdap: z.boolean().optional().default(true)
  })),
  async (c) => {
    const { members, autoLinkLdap } = c.req.valid('json')
    for (const row of members) await assertBankAccess(row, getOperatorUid(c))
    let imported
    try {
      imported = await memberService.bulkCreateMembersFromImport(members as any)
    } catch (err) {
      if (err instanceof memberService.ImportRowsRejected) {
        return c.json({ message: err.message, errors: err.errors }, StatusCodes.BAD_REQUEST)
      }
      throw err
    }
    const results = imported.created
    
    // Log member imports for audit trail
    const { logMemberCreated, logMemberLdapLinked } = useAuditLog()
    const operatorUid = getOperatorUid(c)
    
    results.forEach((member) => {
      logMemberCreated(member.id, member.membershipNumber || '', operatorUid)
    })

    // Attempt automatic LDAP linking if enabled
    let linkedCount = 0
    let unmatchedCount = 0
    if (autoLinkLdap) {
      // The members are already committed at this point - an LDAP outage must
      // not turn the whole import into a 500 (the user would retry and hit
      // duplicate membership numbers), so linking is strictly best-effort
      try {
        return await withLdap(async (client) => {
          // Get proposals for members without LDAP links
          const membersWithoutLdap = results.filter(m => !m.ldapUid)
          if (membersWithoutLdap.length > 0) {
            const proposals = await proposeLdapLinks(client, membersWithoutLdap)
          
            // Unattended: only the exact mail address of a still unlinked account
            // links; name-only matches stay proposals for the board
            const linkedUids = await memberService.getLinkedLdapUids()
            const candidates = proposals.flatMap((p) => {
              const member = membersWithoutLdap.find((m) => m.id === p.memberId)
              const target = member ? autoLinkTarget(member, p, linkedUids) : null
              return target ? [{ memberId: p.memberId, ldapUid: target.uid }] : []
            })
            // Never auto-link leader/board accounts for a non-board operator
            const highConfidenceLinks = []
            for (const link of candidates) {
              if (await isLdapTargetAllowed(client, link.ldapUid, operatorUid)) highConfidenceLinks.push(link)
            }
          
            if (highConfidenceLinks.length > 0) {
              const linkResult = await bulkLinkMembers(highConfidenceLinks)
              linkedCount = linkResult.linked
              const failedIds = new Set(linkResult.failed.map((f) => f.memberId))
            
              // Update results with linked LDAP UIDs
              highConfidenceLinks.forEach(({ memberId, ldapUid }) => {
                if (failedIds.has(memberId)) return
                const member = results.find(m => m.id === memberId)
                if (member) {
                  member.ldapUid = ldapUid
                  logMemberLdapLinked(memberId, ldapUid, operatorUid)
                }
              })
            }
          
            unmatchedCount = membersWithoutLdap.length - linkedCount
          }
        })
      } catch (err) {
        logger.warn('Automatic LDAP linking after import failed', { err: String(err) })
        unmatchedCount = results.length - linkedCount
      }
    }
    
    return c.json({ 
      imported: results.length,
      errors: imported.errors,
      linkedToLdap: linkedCount,
      unmatchedMembers: unmatchedCount,
      members: results 
    }, StatusCodes.CREATED)
  }
)

/**
 * PUT /members/:id - Update a member
 */
app.put(
  '/members/:id',
  zValidator('param', z.object({ id: z.coerce.number() })),
  zValidator('json', UpdateMember, memberValidationHook('update')),
  async (c) => {
    const { id } = c.req.valid('param')
    const data = c.req.valid('json')
    const operatorUid = getOperatorUid(c)

    // A new ldapUid, or a mail sync into the account the member is linked to,
    // must not reach a leader/board account
    const before = await memberService.getMemberById(id)
    await assertBankAccess(data, operatorUid, before)
    await assertMandateAccess(data, operatorUid, before)
    // Withdrawing the publication consent is the board's to record
    if ('publicationConsentAt' in data && !(await isBoardMember(operatorUid))) {
      return c.json({ message: 'Only the board can change the publication consent' }, StatusCodes.FORBIDDEN)
    }
    if ('ldapUid' in data && (data.ldapUid ?? null) !== (before?.ldapUid ?? null)) {
      await guardCurrentLink(before?.ldapUid, operatorUid)
      if (data.ldapUid) await guardLdapUid(data.ldapUid, operatorUid)
    }
    // Only the board writes the LDAP mail (authentik recovery address); others
    // change the member record only
    const touchesLdapMail = !!before?.ldapUid && memberService.changedLdapMail(before, data) !== null
    const syncLdapMail = await isBoardMember(operatorUid)
    // Names and phone are synced into the linked account too: same guard, so
    // a leader cannot rewrite a leader or board account through its member
    const touchesLdapIdentity =
      !!before?.ldapUid && ['firstName', 'lastName', 'phoneMobile', 'phoneLandline'].some((key) => key in data)
    if (before?.ldapUid && (touchesLdapIdentity || (touchesLdapMail && syncLdapMail))) {
      await guardLdapUid(before.ldapUid, operatorUid)
    }

    let member
    try {
      member = await memberService.updateMember(id, data, { syncLdapMail, signedInAs: signedInUid(c) })
    } catch (err) {
      if (isUniqueViolation(err) && data.ldapUid) {
        return c.json({ message: 'This LDAP user is already linked to another member' }, StatusCodes.CONFLICT)
      }
      throw err
    }
    
    // Log member update for audit trail
    const { logMemberUpdated, logLdapUserUpdated } = useAuditLog()
    if (!member.ldapProtected && before?.ldapUid && (touchesLdapIdentity || (touchesLdapMail && syncLdapMail))) {
      const mailWritten = touchesLdapMail && syncLdapMail && !member.ldapMailKept
      const fields = [...(mailWritten ? ['mail'] : []), ...(touchesLdapIdentity ? ['name/phone'] : [])]
      if (fields.length > 0) logLdapUserUpdated(before.ldapUid, fields, operatorUid)
    }
    const changedFields = Object.keys(data)
    logMemberUpdated(id, member.membershipNumber || '', changedFields, operatorUid)
    
    const { ldapMailKept, ...updated } = member
    const shown = await forOperator(operatorUid, updated)
    const notSynced = touchesLdapMail && !syncLdapMail
    return c.json(notSynced || ldapMailKept ? { ...shown, ldapMailSynced: false, ...(ldapMailKept ? { ldapMailKept } : {}) } : shown, StatusCodes.OK)
  }
)

/**
 * POST /members/:id/terminate - Terminate membership (soft delete)
 */
app.post(
  '/members/:id/terminate',
  zValidator('param', z.object({ id: z.coerce.number() })),
  zValidator('json', z.object({ endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })),
  async (c) => {
    const { id } = c.req.valid('param')
    const { endDate } = c.req.valid('json')
    const payload = c.get('jwtPayload') as { sub?: string; name?: string }
    const terminatedBy = payload?.name || getOperatorUid(c)
    const member = await memberService.terminateMembership(id, endDate, terminatedBy)

    const { logMemberUpdated } = useAuditLog()
    logMemberUpdated(member.id, member.membershipNumber || '', ['membershipEndDate', 'terminatedBy'], getOperatorUid(c))

    return c.json(await forOperator(getOperatorUid(c), member), StatusCodes.OK)
  }
)

// Guard for bulk actions: the client must echo how many members the user
// confirmed, so a UI bug can never send more ids than were shown in the
// confirmation dialog
const BulkMemberIds = z
  .object({
    ids: z.array(z.number().int().positive()).min(1).max(500),
    confirmCount: z.number().int().positive(),
  })
  .refine((body) => new Set(body.ids).size === body.ids.length, { message: 'Duplicate member ids', path: ['ids'] })
  .refine((body) => body.confirmCount === body.ids.length, { message: 'confirmCount does not match number of ids', path: ['confirmCount'] })

/**
 * POST /members/bulk-terminate - Terminate several memberships at once
 */
app.post(
  '/members/bulk-terminate',
  zValidator('json', BulkMemberIds.and(z.object({ endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }))),
  async (c) => {
    const { ids, endDate } = c.req.valid('json')
    const payload = c.get('jwtPayload') as { sub?: string; name?: string }
    const terminatedBy = payload?.name || getOperatorUid(c)
    const result = await memberService.bulkTerminateMemberships(ids, endDate, terminatedBy)

    const { logMemberUpdated } = useAuditLog()
    const operatorUid = getOperatorUid(c)
    result.terminated.forEach((member) => {
      logMemberUpdated(member.id, member.membershipNumber || '', ['membershipEndDate', 'terminatedBy'], operatorUid)
    })

    return c.json(
      { terminated: result.terminated.length, skippedIds: result.skippedIds },
      StatusCodes.OK
    )
  }
)

/**
 * POST /members/bulk-delete - Hard delete several members (and their LDAP users)
 */
app.post('/members/bulk-delete', zValidator('json', BulkMemberIds), async (c) => {
  const { ids } = c.req.valid('json')
  const { logMemberDeleted, logLdapUserDeleted } = useAuditLog()
  const operatorUid = getOperatorUid(c)

  // A record holds bank details and the mandate: only the board destroys it
  await assertOperatorIsBoard(operatorUid)
  let deleted = 0
  const failed: Array<{ id: number; error: string }> = []

  // Sequential on purpose: each delete may also remove an LDAP user, and one
  // failure must not abort (or half-apply) the others
  for (const id of ids) {
    try {
      const member = await memberService.getMemberById(id)
      if (member?.ldapUid) await guardLdapUid(member.ldapUid, operatorUid, true)
      await memberService.deleteMember(id)
      deleted++
      if (member) {
        logMemberDeleted(id, member.membershipNumber || '', operatorUid)
        if (member.ldapUid) logLdapUserDeleted(member.ldapUid, operatorUid)
      }
    } catch (err) {
      // Only deliberate refusals (HTTPException) carry text meant for the client
      const message = err instanceof HTTPException ? err.message : 'Delete failed'
      if (!(err instanceof HTTPException)) logger.error('Bulk member delete failed', { id, err })
      failed.push({ id, error: message })
    }
  }

  return c.json({ deleted, failed }, StatusCodes.OK)
})

/**
 * GET /members/:id/terminate/pdf - Download termination confirmation letter
 */
app.get(
  '/members/:id/terminate/pdf',
  zValidator('param', z.object({ id: z.coerce.number() })),
  async (c) => {
    const { id } = c.req.valid('param')
    const payload = c.get('jwtPayload') as { sub?: string; name?: string }
    const senderName = payload?.name || getOperatorUid(c)
    const doc = await pdfService.generateTerminationPdf(id, senderName, getRequestLocale(c))
    return c.body(doc, StatusCodes.OK, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="kuendigung-${id}.pdf"`,
    })
  }
)

/**
 * DELETE /members/:id - Delete a member (hard delete)
 */
app.delete('/members/:id', zValidator('param', DeleteMember), async (c) => {
  const { id } = c.req.valid('param')
  
  // Get member info before deletion for audit log
  const member = await memberService.getMemberById(id)
  const operatorUid = getOperatorUid(c)

  // A record holds bank details and the mandate: only the board destroys it
  await assertOperatorIsBoard(operatorUid)
  // Deleting the member deletes its LDAP user
  if (member?.ldapUid) await guardLdapUid(member.ldapUid, operatorUid, true)
  await memberService.deleteMember(id)
  
  // Log member deletion for audit trail
  if (member) {
    const { logMemberDeleted, logLdapUserDeleted } = useAuditLog()
    logMemberDeleted(id, member.membershipNumber || '', operatorUid)
    if (member.ldapUid) logLdapUserDeleted(member.ldapUid, operatorUid)
  }
  
  return c.json({ message: 'Member deleted' }, StatusCodes.OK)
})

/**
 * POST /members/:id/link-ldap - Link LDAP user to member
 */
app.post(
  '/members/:id/link-ldap',
  zValidator('param', z.object({ id: z.coerce.number() })),
  zValidator('json', z.object({ ldapUid: z.string().min(1, 'LDAP UID required') })),
  async (c) => {
    const { id } = c.req.valid('param')
    const { ldapUid } = c.req.valid('json')
    const operatorUid = getOperatorUid(c)
    const current = await memberService.getMemberById(id)
    if (current?.ldapUid !== ldapUid) await guardCurrentLink(current?.ldapUid, operatorUid)
    await guardLdapUid(ldapUid, operatorUid)
    let member
    try {
      member = await memberService.linkLdapUser(id, ldapUid)
    } catch (err) {
      if (err instanceof memberService.LdapUidTakenError) {
        return c.json(
          {
            message: err.message,
            errors: [{ path: 'ldapUid', message: err.message, code: 'ldap_uid_taken' }],
          },
          StatusCodes.CONFLICT
        )
      }
      throw err
    }
    
    // Log LDAP link for audit trail
    const { logMemberLdapLinked } = useAuditLog()
    logMemberLdapLinked(id, ldapUid, operatorUid)
    
    return c.json(await forOperator(getOperatorUid(c), member), StatusCodes.OK)
  }
)

/**
 * POST /members/:id/unlink-ldap - Unlink LDAP user from member
 */
app.post(
  '/members/:id/unlink-ldap',
  zValidator('param', z.object({ id: z.coerce.number() })),
  async (c) => {
    const { id } = c.req.valid('param')
    
    // Get member before unlinking to get LDAP UID for audit
    const memberBefore = await memberService.getMemberById(id)
    await guardCurrentLink(memberBefore?.ldapUid, getOperatorUid(c))
    const member = await memberService.unlinkLdapUser(id)
    
    // Log LDAP unlink for audit trail
    if (memberBefore?.ldapUid) {
      const { logMemberLdapUnlinked } = useAuditLog()
      const operatorUid = getOperatorUid(c)
      logMemberLdapUnlinked(id, memberBefore.ldapUid, operatorUid)
    }
    
    return c.json(await forOperator(getOperatorUid(c), member), StatusCodes.OK)
  }
)

/**
 * POST /members/:id/create-ldap-user - Create and link a new LDAP user for a member
 */
app.post(
  '/members/:id/create-ldap-user',
  zValidator('param', z.object({ id: z.coerce.number() })),
  async (c) => {
    const { id } = c.req.valid('param')
    const operatorUid = getOperatorUid(c)

    try {
      const result = await memberService.createAndLinkLdapUserForMember(id, operatorUid)
      return c.json(result, StatusCodes.CREATED)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to create LDAP user'

      if (message === 'Member not found') {
        return c.json({ message }, StatusCodes.NOT_FOUND)
      }

      if (message === 'Member already has an LDAP user') {
        return c.json({ message }, StatusCodes.CONFLICT)
      }

      logger.error('Failed to create LDAP user for member', {
        err: message,
        memberId: id,
        operatorUid,
      })

      return c.json({ message: 'Failed to create LDAP user' }, StatusCodes.INTERNAL_SERVER_ERROR)
    }
  }
)

/**
 * GET /members/ldap/search - Search LDAP users
 */
app.get('/members/ldap/search', zValidator('query', LdapUserFilterSchema), async (c) => {
  try {
    const filter = c.req.valid('query')
    const users = await withLdap((client) => ldapUserService.searchLdapUsers(client, filter))
    return c.json(users, StatusCodes.OK)
  } catch (err) {
    logger.error('Failed to search LDAP users', { err: String(err) })
    return c.json({ error: 'Failed to search LDAP users' }, StatusCodes.INTERNAL_SERVER_ERROR)
  }
})
/**
 * POST /members/bulk-link-ldap - Bulk link members to LDAP users
 */
app.post(
  '/members/bulk-link-ldap',
  zValidator('json', z.object({
    links: z.array(z.object({
      memberId: z.number().int().positive(),
      ldapUid: z.string().min(1),
    }))
  })),
  async (c) => {
    const { links } = c.req.valid('json')
    const operatorUid = getOperatorUid(c)
    for (const uid of new Set(links.map((l) => l.ldapUid))) await guardLdapUid(uid, operatorUid)
    const result = await bulkLinkMembers(links)
    
    // Log bulk LDAP links for audit trail
    const { logMemberLdapLinked } = useAuditLog()
    
    // Log each successful link
    const failedIds = new Set(result.failed.map((f) => f.memberId))
    links.forEach(({ memberId, ldapUid }) => {
      if (failedIds.has(memberId)) return
      logMemberLdapLinked(memberId, ldapUid, operatorUid)
    })
    
    return c.json(result, StatusCodes.OK)
  }
)