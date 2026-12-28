// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { Hono, type Context } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { StatusCodes } from 'http-status-codes'
import { getOperatorUid, isBoardMember, requireAuth, requireBoard } from '../middleware/auth'
import { withLdap } from '../withLdap'
import { logger } from '../common/logger'
import * as ldapUserService from '../services/ldapUserService'
import * as dunningService from '../services/dunningService'
import { composeDunningEmail, generateDunningPdf, type DunningLetter } from '../services/dunningLetter'
import {
  DunningDryRun,
  DunningFilter,
  DunningManual,
  DunningManualUpdate,
  DunningPreview,
  DunningSecondNotice,
  DunningSend,
  DunningStatusUpdate,
} from '../models/dunning'
import { getConfig } from '../config'

export const app = new Hono()

const IdParam = zValidator('param', z.object({ id: z.coerce.number().int().positive() }))

/**
 * The operator as the letters name them: the LDAP cn, read here, never the
 * name claim of the token (the signature of a legal notice is not client input).
 * Without a readable entry the uid stands in.
 */
async function ldapSigner(uid: string): Promise<{ name: string; mobile: string }> {
  try {
    return await withLdap(async (client) => {
      const user = await ldapUserService.getLdapUserByUid(client, uid)
      return { name: user?.cn?.trim() || uid, mobile: user?.mobile || '' }
    })
  } catch (err) {
    logger.warn('Could not read the signer from LDAP', { err: String(err) })
    return { name: uid, mobile: '' }
  }
}

async function signerOf(c: Context): Promise<dunningService.Signer> {
  const uid = getOperatorUid(c)
  return { uid, name: (await ldapSigner(uid)).name }
}

/**
 * GET /dunning/access - Registered before the board middleware: the frontend
 * asks this to decide whether to show the feature, and the signature fields
 * are prefilled from the answer.
 */
app.get('/dunning/access', requireAuth(), async (c) => {
  const uid = getOperatorUid(c)
  // A wrong LDAP_BOARD_DN must hide the feature, not break every page that asks
  const allowed = await isBoardMember(uid).catch((err: unknown) => {
    logger.error('Board check failed', { err: String(err) })
    return false
  })
  if (!allowed) return c.json({ allowed: false })
  const { name, mobile } = await ldapSigner(uid)
  return c.json({
    allowed: true,
    signerName: name,
    signerPhone: mobile,
    semesterFeeCents: getConfig().dunning.semesterFeeCents,
  })
})

// Covers /dunning itself as well
app.use('/dunning/*', requireBoard())

const previewBody = (preview: {
  letter: DunningLetter
  recipient: string | null
}): { recipient: string | null; subject: string; text: string } => {
  const { subject, text } = composeDunningEmail(preview.letter)
  return { recipient: preview.recipient, subject, text }
}

const pdfResponse = (c: Context, pdf: Uint8Array<ArrayBuffer>, name: string): Response =>
  c.body(pdf, StatusCodes.OK, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="${name}"`,
  })

app.get('/dunning', zValidator('query', DunningFilter), async (c) =>
  c.json(await dunningService.listCases(c.req.valid('query').status))
)

app.post('/dunning/preview', zValidator('json', DunningPreview), async (c) => {
  const { memberId, ...claim } = c.req.valid('json')
  return c.json(previewBody(await dunningService.previewFirstNotice(memberId, claim, await signerOf(c))))
})

app.post('/dunning/preview/pdf', zValidator('json', DunningPreview), async (c) => {
  const { memberId, ...claim } = c.req.valid('json')
  const { letter } = await dunningService.previewFirstNotice(memberId, claim, await signerOf(c))
  return pdfResponse(c, await generateDunningPdf(letter), 'mahnung-vorschau.pdf')
})

app.post('/dunning/send/dry-run', zValidator('json', DunningDryRun), async (c) => {
  const { memberIds, ...claim } = c.req.valid('json')
  return c.json(await dunningService.dryRunFirstNotices(memberIds, claim))
})

app.post('/dunning/send', zValidator('json', DunningSend), async (c) => {
  const { memberIds, confirmHash, ...claim } = c.req.valid('json')
  return c.json({ results: await dunningService.sendFirstNotices(memberIds, claim, await signerOf(c), confirmHash) })
})

app.post('/dunning/:id/second/preview', IdParam, zValidator('json', DunningSecondNotice), async (c) =>
  c.json(
    previewBody(
      await dunningService.previewSecondNotice(c.req.valid('param').id, c.req.valid('json'), await signerOf(c))
    )
  )
)

app.post('/dunning/:id/second/preview/pdf', IdParam, zValidator('json', DunningSecondNotice), async (c) => {
  const { letter } = await dunningService.previewSecondNotice(
    c.req.valid('param').id,
    c.req.valid('json'),
    await signerOf(c)
  )
  return pdfResponse(c, await generateDunningPdf(letter), 'mahnung-vorschau.pdf')
})

app.post('/dunning/:id/second', IdParam, zValidator('json', DunningSecondNotice), async (c) => {
  await dunningService.sendSecondNotice(c.req.valid('param').id, c.req.valid('json'), await signerOf(c))
  return c.json({ ok: true })
})

app.post('/dunning/:id/return-notice/preview', IdParam, zValidator('json', DunningSecondNotice), async (c) =>
  c.json(
    previewBody(
      await dunningService.previewReturnNotice(c.req.valid('param').id, c.req.valid('json'), await signerOf(c))
    )
  )
)

app.post('/dunning/:id/return-notice/preview/pdf', IdParam, zValidator('json', DunningSecondNotice), async (c) => {
  const { letter } = await dunningService.previewReturnNotice(
    c.req.valid('param').id,
    c.req.valid('json'),
    await signerOf(c)
  )
  return pdfResponse(c, await generateDunningPdf(letter), 'ruecklastschrift-vorschau.pdf')
})

app.post('/dunning/:id/return-notice', IdParam, zValidator('json', DunningSecondNotice), async (c) => {
  await dunningService.sendReturnNotice(c.req.valid('param').id, c.req.valid('json'), await signerOf(c))
  return c.json({ ok: true })
})

app.post('/dunning/manual', zValidator('json', DunningManual), async (c) => {
  const { memberId, ...input } = c.req.valid('json')
  return c.json(await dunningService.recordManualCase(memberId, input, await signerOf(c)), StatusCodes.CREATED)
})

app.put('/dunning/:id/manual', IdParam, zValidator('json', DunningManualUpdate), async (c) => {
  const { warnings } = await dunningService.updateManualCase(c.req.valid('param').id, c.req.valid('json'), await signerOf(c))
  return c.json({ ok: true, warnings })
})

app.delete('/dunning/:id/manual', IdParam, async (c) => {
  await dunningService.deleteManualCase(c.req.valid('param').id, getOperatorUid(c))
  return c.json({ ok: true })
})

app.patch('/dunning/:id', IdParam, zValidator('json', DunningStatusUpdate), async (c) => {
  const { status, reason } = c.req.valid('json')
  await dunningService.setStatus(c.req.valid('param').id, status, getOperatorUid(c), reason)
  return c.json({ ok: true })
})

app.get('/dunning/:id/pdf', IdParam, async (c) => {
  const { id } = c.req.valid('param')
  const { pdf, rebuilt } = await dunningService.casePdf(id)
  const response = pdfResponse(c, pdf, `mahnung-${id}.pdf`)
  // A case from before snapshots: the PDF is rebuilt from current data and may differ from what was sent
  if (rebuilt) response.headers.set('X-Letter-Rebuilt', 'true')
  return response
})
