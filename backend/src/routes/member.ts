import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { StatusCodes } from 'http-status-codes'
import { requireFieldLeader, getOperatorUid } from '../middleware/auth'
import { useAuditLog } from '../services/auditLog'
import * as memberService from '../services/memberService'
import * as pdfService from '../services/pdfService'
import * as ldapUserService from '../services/ldapUserService'
import { proposeLdapLinks, bulkLinkMembers } from '../services/ldapMatcher'
import {
  InsertMember,
  InsertMemberImport,
  UpdateMember,
  MemberFilter,
  DeleteMember,
} from '../models/member'
import { LdapUserFilterSchema } from '../models/ldapUser'
import { getLdapClient, safeUnbind } from '../ldap'
import { z } from 'zod'
import { logger } from '../common/logger'
import { validationErrorResponse, validationIssues } from '../common/validation'

export const app = new Hono()

// Protect all routes - requires authentication and current field-leader
// group membership (re-checked per request, matching /ldap/users/*)
app.use('/*', requireFieldLeader())

function maskValue(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value
  }

  if (value.length <= 2) {
    return '*'.repeat(value.length)
  }

  return `${value.slice(0, 2)}***`
}

function sanitizeMemberPayload(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {}
  }

  const source = payload as Record<string, unknown>
  const sanitized: Record<string, unknown> = {}
  const sensitiveFields = new Set([
    'iban',
    'bic',
    'emailPrivate',
    'emailUniversity',
    'phoneMobile',
    'phoneLandline',
    'street',
    'houseNumber',
    'postalCode',
    'city',
    'studentId',
    'birthDate',
  ])

  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) {
      continue
    }

    if (sensitiveFields.has(key)) {
      sanitized[key] = maskValue(value)
      continue
    }

    sanitized[key] = value
  }

  return sanitized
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
 * Hook for the member create/update validators: logs what was refused (with
 * personal data masked) and answers with the field paths, so the form can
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
      payload: sanitizeMemberPayload(result.data),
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
  return c.json(members, StatusCodes.OK)
})

/**
 * GET /members/bank-details - readable bank details of all members.
 *
 * The only way to the decrypted IBANs (SEPA export, CSV export including
 * bank details), so every call is written to the audit log.
 */
app.get('/members/bank-details', async (c) => {
  const details = await memberService.getBankDetails()

  const { logBankDetailsExported } = useAuditLog()
  logBankDetailsExported(details.length, getOperatorUid(c))

  return c.json(details, StatusCodes.OK)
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
  let client
  try {
    client = await getLdapClient()
    
    // Get all members without LDAP links
    const unlinkedMembers = await memberService.getMembers({ limit: 5000 })
    const membersWithoutLdap = unlinkedMembers.filter((m) => !m.ldapUid)
    
    if (membersWithoutLdap.length === 0) {
      return c.json({ proposals: [] }, StatusCodes.OK)
    }
    
    // Never propose a uid that already belongs to a member record
    const takenUids = new Set(unlinkedMembers.map((m) => m.ldapUid).filter((u): u is string => !!u))
    const proposals = (await proposeLdapLinks(client, membersWithoutLdap)).map((p) =>
      p.proposedUser && takenUids.has(p.proposedUser.uid)
        ? { ...p, proposedUser: null, isUnmatched: true, reason: 'LDAP user is already linked to another member' }
        : p
    )
    return c.json({ proposals }, StatusCodes.OK)
  } catch (err) {
    logger.error('Failed to propose LDAP links', { err: String(err) })
    return c.json({ error: 'Failed to propose LDAP links' }, StatusCodes.INTERNAL_SERVER_ERROR)
  } finally {
    await safeUnbind(client)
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

  return c.json(member, StatusCodes.OK)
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

  return c.json(member, StatusCodes.OK)
})

/**
 * POST /members - Create a new member
 */
app.post('/members', zValidator('json', InsertMember, memberValidationHook('create')), async (c) => {
  const data = c.req.valid('json')
  const member = await memberService.createMember(data, getRequestLocale(c))
  
  // Log member creation for audit trail
  const { logMemberCreated, logLdapUserCreated, logMemberLdapLinked } = useAuditLog()
  const operatorUid = getOperatorUid(c)
  logMemberCreated(member.id, member.membershipNumber || '', member.firstName || '', member.lastName || '', operatorUid)
  
  // Log automatic LDAP user creation and linking if it happened
  if (member.ldapUid) {
    logLdapUserCreated(member.ldapUid, operatorUid)
    logMemberLdapLinked(member.id, member.ldapUid, operatorUid)
  }
  
  return c.json(member, StatusCodes.CREATED)
})

/**
 * POST /members/import - Bulk import members from CSV
 */
app.post(
  '/members/import',
  zValidator('json', z.object({ 
    members: z.array(InsertMemberImport),
    autoLinkLdap: z.boolean().optional().default(true)
  })),
  async (c) => {
    const { members, autoLinkLdap } = c.req.valid('json')
    const results = await memberService.bulkCreateMembersFromImport(members as any)
    
    // Log member imports for audit trail
    const { logMemberCreated, logMemberLdapLinked } = useAuditLog()
    const operatorUid = getOperatorUid(c)
    
    results.forEach((member) => {
      logMemberCreated(member.id, member.membershipNumber || '', member.firstName || '', member.lastName || '', operatorUid)
    })

    // Attempt automatic LDAP linking if enabled
    let linkedCount = 0
    let unmatchedCount = 0
    if (autoLinkLdap) {
      // The members are already committed at this point - an LDAP outage must
      // not turn the whole import into a 500 (the user would retry and hit
      // duplicate membership numbers), so linking is strictly best-effort
      let client
      try {
        client = await getLdapClient()
        // Get proposals for members without LDAP links
        const membersWithoutLdap = results.filter(m => !m.ldapUid)
        if (membersWithoutLdap.length > 0) {
          const proposals = await proposeLdapLinks(client, membersWithoutLdap)
          
          // Auto-link only high-confidence matches (score >= 80)
          const highConfidenceLinks = proposals
            .filter(p => !p.isUnmatched && p.matchScore >= 80 && p.proposedUser)
            .map(p => ({ memberId: p.memberId, ldapUid: p.proposedUser!.uid }))
          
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
          
          unmatchedCount = proposals.filter(p => p.isUnmatched || p.matchScore < 80).length
        }
      } catch (err) {
        logger.warn('Automatic LDAP linking after import failed', { err: String(err) })
        unmatchedCount = results.length - linkedCount
      } finally {
        await safeUnbind(client)
      }
    }
    
    return c.json({ 
      imported: results.length, 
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
    const member = await memberService.updateMember(id, data)
    
    // Log member update for audit trail
    const { logMemberUpdated } = useAuditLog()
    const operatorUid = getOperatorUid(c)
    const changedFields = Object.keys(data)
    logMemberUpdated(id, member.membershipNumber || '', changedFields, operatorUid)
    
    return c.json(member, StatusCodes.OK)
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

    return c.json(member, StatusCodes.OK)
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
  const { logMemberDeleted } = useAuditLog()
  const operatorUid = getOperatorUid(c)

  let deleted = 0
  const failed: Array<{ id: number; error: string }> = []

  // Sequential on purpose: each delete may also remove an LDAP user, and one
  // failure must not abort (or half-apply) the others
  for (const id of ids) {
    try {
      const member = await memberService.getMemberById(id)
      await memberService.deleteMember(id)
      deleted++
      if (member) {
        logMemberDeleted(id, member.membershipNumber || '', member.firstName, member.lastName, operatorUid)
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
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
  
  await memberService.deleteMember(id)
  
  // Log member deletion for audit trail
  if (member) {
    const { logMemberDeleted } = useAuditLog()
      const operatorUid = getOperatorUid(c)
    logMemberDeleted(id, member.membershipNumber || '', member.firstName, member.lastName, operatorUid)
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
    const operatorUid = getOperatorUid(c)
    logMemberLdapLinked(id, ldapUid, operatorUid)
    
    return c.json(member, StatusCodes.OK)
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
    const member = await memberService.unlinkLdapUser(id)
    
    // Log LDAP unlink for audit trail
    if (memberBefore?.ldapUid) {
      const { logMemberLdapUnlinked } = useAuditLog()
      const operatorUid = getOperatorUid(c)
      logMemberLdapUnlinked(id, memberBefore.ldapUid, operatorUid)
    }
    
    return c.json(member, StatusCodes.OK)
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

      return c.json({ message }, StatusCodes.INTERNAL_SERVER_ERROR)
    }
  }
)

/**
 * GET /members/ldap/search - Search LDAP users
 */
app.get('/members/ldap/search', zValidator('query', LdapUserFilterSchema), async (c) => {
  let client
  try {
    const filter = c.req.valid('query')
    client = await getLdapClient()
    const users = await ldapUserService.searchLdapUsers(client, filter)
    return c.json(users, StatusCodes.OK)
  } catch (err) {
    logger.error('Failed to search LDAP users', { err: String(err) })
    return c.json({ error: 'Failed to search LDAP users' }, StatusCodes.INTERNAL_SERVER_ERROR)
  } finally {
    await safeUnbind(client)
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
    const result = await bulkLinkMembers(links)
    
    // Log bulk LDAP links for audit trail
    const { logMemberLdapLinked } = useAuditLog()
    const operatorUid = getOperatorUid(c)
    
    // Log each successful link
    const failedIds = new Set(result.failed.map((f) => f.memberId))
    links.forEach(({ memberId, ldapUid }) => {
      if (failedIds.has(memberId)) return
      logMemberLdapLinked(memberId, ldapUid, operatorUid)
    })
    
    return c.json(result, StatusCodes.OK)
  }
)