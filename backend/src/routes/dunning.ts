import { Hono, type Context } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { StatusCodes } from 'http-status-codes'
import { getOperatorUid, isBoardMember, requireAuth, requireBoard } from '../middleware/auth'
import { getLdapClient, safeUnbind } from '../ldap'
import { logger } from '../common/logger'
import * as ldapUserService from '../services/ldapUserService'
import * as dunningService from '../services/dunningService'
import { composeDunningEmail, generateDunningPdf, type DunningLetter } from '../services/dunningLetter'
import {
  DunningFilter,
  DunningPreview,
  DunningSecondNotice,
  DunningSend,
  DunningStatusUpdate,
} from '../models/dunning'

export const app = new Hono()

const IdParam = zValidator('param', z.object({ id: z.coerce.number().int().positive() }))

function signerOf(c: Context): dunningService.Signer {
  const uid = getOperatorUid(c)
  const payload = c.get('jwtPayload') as { name?: string } | undefined
  return { uid, name: payload?.name || uid }
}

async function ldapMobile(uid: string): Promise<string> {
  let client
  try {
    client = await getLdapClient()
    return (await ldapUserService.getLdapUserByUid(client, uid))?.mobile || ''
  } catch (err) {
    logger.warn('Could not read the signer phone from LDAP', { err: String(err) })
    return ''
  } finally {
    await safeUnbind(client)
  }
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
  const { name } = signerOf(c)
  return c.json({
    allowed: true,
    signerName: name,
    signerPhone: await ldapMobile(uid),
    semesterFeeCents: Number(process.env['DUNNING_SEMESTER_FEE_CENTS']) || 1500,
  })
})

app.use('/dunning/*', requireBoard())
app.use('/dunning', requireBoard())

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
  return c.json(previewBody(await dunningService.previewFirstNotice(memberId, claim, signerOf(c))))
})

app.post('/dunning/preview/pdf', zValidator('json', DunningPreview), async (c) => {
  const { memberId, ...claim } = c.req.valid('json')
  const { letter } = await dunningService.previewFirstNotice(memberId, claim, signerOf(c))
  return pdfResponse(c, await generateDunningPdf(letter), 'mahnung-vorschau.pdf')
})

app.post('/dunning/send', zValidator('json', DunningSend), async (c) => {
  const { memberIds, ...claim } = c.req.valid('json')
  return c.json({ results: await dunningService.sendFirstNotices(memberIds, claim, signerOf(c)) })
})

app.post('/dunning/:id/second/preview', IdParam, zValidator('json', DunningSecondNotice), async (c) =>
  c.json(
    previewBody(
      await dunningService.previewSecondNotice(c.req.valid('param').id, c.req.valid('json'), signerOf(c))
    )
  )
)

app.post('/dunning/:id/second/preview/pdf', IdParam, zValidator('json', DunningSecondNotice), async (c) => {
  const { letter } = await dunningService.previewSecondNotice(
    c.req.valid('param').id,
    c.req.valid('json'),
    signerOf(c)
  )
  return pdfResponse(c, await generateDunningPdf(letter), 'mahnung-vorschau.pdf')
})

app.post('/dunning/:id/second', IdParam, zValidator('json', DunningSecondNotice), async (c) => {
  await dunningService.sendSecondNotice(c.req.valid('param').id, c.req.valid('json'), signerOf(c))
  return c.json({ ok: true })
})

app.patch('/dunning/:id', IdParam, zValidator('json', DunningStatusUpdate), async (c) => {
  await dunningService.setStatus(c.req.valid('param').id, c.req.valid('json').status, getOperatorUid(c))
  return c.json({ ok: true })
})

app.get('/dunning/:id/pdf', IdParam, async (c) => {
  const { id } = c.req.valid('param')
  return pdfResponse(c, await dunningService.casePdf(id), `mahnung-${id}.pdf`)
})
