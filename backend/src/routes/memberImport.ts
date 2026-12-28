// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { Hono } from 'hono'
import { StatusCodes } from 'http-status-codes'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { zValidator } from '@hono/zod-validator'
import { requireBoard, getOperatorUid } from '../middleware/auth'
import { limitBodySize } from '../middleware/limitBodySize'
import { isLdapTargetAllowed } from '../services/ldapGuard'
import { useAuditLog } from '../services/auditLog'
import { proposeLdapLinks, bulkLinkMembers } from '../services/ldapMatcher'
import { autoLinkTarget } from '../services/ldapMatchScore'
import { getLinkedLdapUids, type MemberWithMaskedBank } from '../services/memberService'
import { commitImport, dryRun, errorReportCsv } from '../services/memberImport'
import { MAX_IMPORT_BYTES, templateCsv } from '../services/memberCsv'
import { withLdap } from '../withLdap'
import { logger } from '../common/logger'

/**
 * Board-only CSV import, mounted at /members/import (see docs/1-features.md):
 * GET /template, POST /dry-run (multipart `file`), POST /commit, POST /errors
 */
export const app = new Hono()

app.use('/*', requireBoard())

const csvHeaders = (name: string): Record<string, string> => ({
  'content-type': 'text/csv; charset=utf-8',
  'content-disposition': `attachment; filename="${name}"`,
  'cache-control': 'no-store',
})

app.get('/template', (c) => c.body(templateCsv(), StatusCodes.OK, csvHeaders('mitglieder-vorlage.csv')))

// A little above the file limit: the multipart envelope
app.post('/dry-run', limitBodySize(MAX_IMPORT_BYTES + 64 * 1024), async (c) => {
  let form
  try {
    form = await c.req.parseBody()
  } catch {
    throw new HTTPException(StatusCodes.BAD_REQUEST, { message: 'Expected a multipart upload with a file' })
  }
  const file = form['file']
  if (!(file instanceof File)) throw new HTTPException(StatusCodes.BAD_REQUEST, { message: 'No file in the upload' })
  if (file.size > MAX_IMPORT_BYTES) throw new HTTPException(StatusCodes.REQUEST_TOO_LONG, { message: 'The file is larger than 1 MB' })
  const result = await dryRun(new Uint8Array(await file.arrayBuffer()), getOperatorUid(c))
  return c.json(result)
})

// POST, not GET: the token stays out of URLs and their logs
const tokenBody = zValidator('json', z.object({ token: z.string().min(20).max(100) }))

app.post('/errors', tokenBody, (c) => {
  const csv = errorReportCsv(c.req.valid('json').token, getOperatorUid(c))
  return c.body(csv, StatusCodes.OK, csvHeaders('mitglieder-import-fehler.csv'))
})

/**
 * Database rows only: no LDAP account is created and no mail is sent. An
 * account that already exists is linked when its mail is exactly the
 * member's (best effort, name-only matches stay proposals for the board).
 */
async function linkExistingAccounts(created: MemberWithMaskedBank[], operatorUid: string): Promise<{ linked: number; unmatched: number }> {
  const { logMemberLdapLinked } = useAuditLog()
  let linked = 0
  // The members are committed already: an LDAP outage must not turn the import into an error
  try {
    await withLdap(async (client) => {
      const proposals = await proposeLdapLinks(client, created)
      const linkedUids = await getLinkedLdapUids()
      const candidates = []
      for (const p of proposals) {
        const member = created.find((m) => m.id === p.memberId)
        const target = member ? autoLinkTarget(member, p, linkedUids) : null
        // Never auto-link leader/board accounts for a non-board operator (the route is board-only; kept as the shared guard)
        if (target && (await isLdapTargetAllowed(client, target.uid, operatorUid))) candidates.push({ memberId: p.memberId, ldapUid: target.uid })
      }
      if (candidates.length === 0) return
      const result = await bulkLinkMembers(candidates)
      const failed = new Set(result.failed.map((f) => f.memberId))
      linked = result.linked
      for (const { memberId, ldapUid } of candidates) if (!failed.has(memberId)) logMemberLdapLinked(memberId, ldapUid, operatorUid)
    })
  } catch (err) {
    logger.warn('Automatic LDAP linking after import failed', { err: String(err) })
  }
  return { linked, unmatched: created.length - linked }
}

app.post(
  '/commit',
  zValidator('json', z.object({ token: z.string().min(20).max(100), autoLinkLdap: z.boolean().optional().default(true) })),
  async (c) => {
    const { token, autoLinkLdap } = c.req.valid('json')
    const operatorUid = getOperatorUid(c)
    const { counts, created } = await commitImport(token, operatorUid)
    const link = autoLinkLdap && created.length > 0 ? await linkExistingAccounts(created, operatorUid) : { linked: 0, unmatched: created.length }
    return c.json({ imported: created.length, skippedDuplicates: counts.skipDuplicate, errors: counts.error, linkedToLdap: link.linked, unmatchedMembers: link.unmatched }, StatusCodes.CREATED)
  }
)
