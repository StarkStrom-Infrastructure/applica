// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { Hono } from 'hono'
import { z } from 'zod'
import { zValidator } from '@hono/zod-validator'
import { StatusCodes } from 'http-status-codes'
import { logger } from '../common/logger'
import { rateLimit, windowBudget } from '../middleware/rateLimit'
import { isTrustedAddress } from '../common/trustedNetworks'
import { limitBodySize } from '../middleware/limitBodySize'
import { clientIp } from '../common/clientIp'
import { requireFieldLeader, requireBoard, getOperatorUid, isBoardMember } from '../middleware/auth'
import * as pdfService from '../services/pdfService'
import { useAuditLog } from '../services/auditLog'
import * as applicationService from '../services/membershipApplicationService'
import {
  InsertMembershipApplication,
  ConfirmMembershipApplication,
} from '../models/membershipApplication'
import { createAltchaChallenge, publicCaptchaConfig, verifyCaptcha } from '../common/captcha'
import {
  sendApplicationConfirmationEmail,
  sendApplicationBoardNotification,
  sendApplicationReceiptEmail,
  sendApplicationRejectedEmail,
  frontendBaseUrl,
  apiBaseUrl,
} from '../services/emailService'
import { requestLocale } from '../common/util'
import { getConfig } from '../config'

/**
 * The public membership application form. These are the only routes that
 * work without a login, so they are rate limited more tightly than the rest
 * of the API and never reveal whether an address already applied.
 */
export const app = new Hono()

// The global limit is 50 MB for CSV imports; nobody needs that to send an
// application, and this route is the only one open without a login
const publicBodyLimit = limitBodySize(1024 * 1024)

const HOUR = 60 * 60 * 1000

// Applications per address per hour. The default suits a form reached from
// the internet; a club where everyone registers from the same wifi should
// raise it, or list that network in RATE_LIMIT_TRUSTED_NETWORKS.
const submitRateLimit = rateLimit({
  windowMs: HOUR,
  max: getConfig().rateLimit.application,
  methods: ['POST'],
})
// All submissions of an hour together, however many addresses they come from:
// each one sends a mail from the club and adds a record
const submitBudget = windowBudget(getConfig().rateLimit.applicationTotal, HOUR)
// Attempts per hour to guess a confirmation token. Opening the confirmation
// page costs two (the status lookup and the button). HEAD is not counted:
// mail scanners probe links with it, and an answer without a body tells
// nothing about a token.
const confirmRateLimit = rateLimit({
  windowMs: HOUR,
  max: getConfig().rateLimit.applicationConfirm,
  methods: ['GET', 'POST'],
})
// Challenges are cheap to hand out but not free: a widget asks for one per
// visit, a reload gets another
const challengeRateLimit = rateLimit({
  windowMs: HOUR,
  max: getConfig().rateLimit.captchaChallenge,
  methods: ['GET'],
})

/**
 * The confirmation link in the mail opens a page in the portal that shows a
 * button; only pressing it confirms (POST /membership-applications/confirm).
 * Mail scanners open links with HEAD and GET, and Hono answers HEAD with the
 * GET handler - so nothing reachable by GET or HEAD may confirm anything.
 */
const confirmationPage = (token: string): string =>
  `${frontendBaseUrl()}/mitgliedsantrag/bestaetigen?token=${encodeURIComponent(token)}`

// A page with a button, not a link that confirms by itself: mail scanners
// open every link in a mail (see confirmationPage)
const sendConfirmationMail = (
  application: { emailPrivate: string; firstName: string },
  token: string,
  locale: 'en' | 'de'
): Promise<unknown> =>
  sendApplicationConfirmationEmail(
    application.emailPrivate,
    application.firstName,
    confirmationPage(token),
    applicationService.CONFIRMATION_VALID_DAYS,
    locale
  )

/**
 * POST /membership-applications - submit the form (public)
 */
app.post(
  '/membership-applications',
  publicBodyLimit,
  submitRateLimit,
  zValidator('json', InsertMembershipApplication, (result, c) => {
    if (result.success) {
      return
    }

    const issues = (result.error?.issues ?? []).map((issue: { path?: unknown[]; message?: string; code?: string }) => ({
      path: Array.isArray(issue.path) ? issue.path.join('.') : '',
      message: issue.message || 'Invalid value',
      code: issue.code || 'invalid',
    }))

    // Never log the payload here: it holds the applicant's personal data
    logger.warn('Membership application validation failed', {
      issuePaths: issues.map((i) => i.path),
    })

    return c.json({ message: 'Validation error', errors: issues }, StatusCodes.BAD_REQUEST)
  }),
  async (c) => {
    const data = c.req.valid('json')
    const ip = clientIp(c)

    if (!(await verifyCaptcha(data.captchaToken, ip))) {
      logger.warn('AUDIT: Captcha rejected', {
        action: 'CAPTCHA_FAILED',
        ip: ip || 'unknown',
        path: '/membership-applications',
        timestamp: new Date().toISOString(),
      })
      // Said plainly: unlike the duplicate check below, this is something the
      // applicant can fix by solving the captcha again
      return c.json({ message: 'Captcha verification failed' }, StatusCodes.BAD_REQUEST)
    }

    // Trusted networks are outside the hourly total: a registration evening
    // goes on during a flood
    const counted = !isTrustedAddress(ip)
    const limitReached = (wait: number): Response => {
      // Not "RATE_LIMITED": log watchers ban that address, and this one did nothing wrong
      logger.warn('AUDIT: Hourly limit for applications reached', {
        action: 'APPLICATION_LIMIT_REACHED',
        path: '/membership-applications',
        timestamp: new Date().toISOString(),
      })
      return c.json({ message: 'Too many requests' }, StatusCodes.TOO_MANY_REQUESTS, { 'Retry-After': String(wait) })
    }
    // Asked before the duplicate check, so that a full hour answers the same
    // for every address; counted after it, as only those below are stored
    const full = counted ? submitBudget.wait() : 0
    if (full > 0) {
      return limitReached(full)
    }

    // Same answer either way: the form must not reveal who already applied
    const open = await applicationService.countOpenApplicationsForEmail(data.emailPrivate)
    if (open >= 3) {
      logger.warn('Membership application throttled: too many open applications for this address')
      return c.json({ message: 'Application received' }, StatusCodes.ACCEPTED)
    }

    // Parallel requests may have filled it meanwhile
    const wait = counted ? submitBudget.take() : 0
    if (wait > 0) {
      return limitReached(wait)
    }

    const { application, token } = await applicationService.createApplication(data, ip)

    // Sent in the background on purpose: the application is stored, and a
    // slow or unreachable mail server must not hold the form open
    void sendConfirmationMail(application, token, requestLocale(c)).catch((err) =>
      logger.error('Failed to send application confirmation mail', {
        err: String(err),
        applicationId: application.id,
      })
    )

    const { logMembershipApplicationSubmitted } = useAuditLog()
    logMembershipApplicationSubmitted(application.id, applicationService.anonymizeIp(ip) || 'unknown')

    return c.json({ message: 'Application received' }, StatusCodes.ACCEPTED)
  }
)

/**
 * GET /membership-applications/confirm?token=... - where the links of mails
 * sent before the confirmation page existed point. Only redirects to that
 * page, so it changes nothing, whoever opens it.
 */
app.get(
  '/membership-applications/confirm',
  zValidator('query', ConfirmMembershipApplication, (result, c) =>
    result.success ? undefined : c.redirect(`${frontendBaseUrl()}/mitgliedsantrag/bestaetigt?status=invalid`, StatusCodes.SEE_OTHER)
  ),
  (c) => c.redirect(confirmationPage(c.req.valid('query').token), StatusCodes.SEE_OTHER)
)

/**
 * GET /membership-applications/confirm/status?token=... - what the link
 * stands for, read-only: `unconfirmed`, `confirmed` or `invalid` (public).
 * The confirmation page asks this before it shows the button.
 */
app.get(
  '/membership-applications/confirm/status',
  confirmRateLimit,
  zValidator('query', ConfirmMembershipApplication, (result, c) =>
    result.success ? undefined : c.json({ state: 'invalid' }, StatusCodes.OK)
  ),
  async (c) => {
    const { token } = c.req.valid('query')
    return c.json({ state: await applicationService.getConfirmationState(token) }, StatusCodes.OK)
  }
)

/**
 * POST /membership-applications/confirm - the button on the confirmation
 * page (public, token in the body). Answers `confirmed` the first time and
 * `already-confirmed` after that; 400 `invalid` for an unknown or expired
 * token.
 */
app.post(
  '/membership-applications/confirm',
  publicBodyLimit,
  confirmRateLimit,
  zValidator('json', ConfirmMembershipApplication, (result, c) =>
    result.success ? undefined : c.json({ state: 'invalid' }, StatusCodes.BAD_REQUEST)
  ),
  async (c) => {
    const { token } = c.req.valid('json')
    const result = await applicationService.confirmApplication(token)

    if (result.state === 'invalid') {
      return c.json({ state: 'invalid' }, StatusCodes.BAD_REQUEST)
    }

    if (result.state === 'confirmed') {
      const { application } = result
      // In the background: the applicant should see the result immediately.
      // Always German: it goes to the board, whatever language the
      // applicant uses the form in.
      void sendApplicationBoardNotification(application, 'de').catch((err) =>
        logger.error('Failed to notify the board about an application', {
          err: String(err),
          applicationId: application.id,
        })
      )

      const { logMembershipApplicationConfirmed } = useAuditLog()
      logMembershipApplicationConfirmed(application.id)
    }

    return c.json({ state: result.state }, StatusCodes.OK)
  }
)

/**
 * GET /membership-applications/captcha - which captcha the form should show,
 * if any (public, no secrets)
 */
app.get('/membership-applications/captcha', (c) => {
  const challengeUrl = `${apiBaseUrl()}/membership-applications/captcha/challenge`
  return c.json(publicCaptchaConfig(challengeUrl), StatusCodes.OK)
})

/**
 * GET /membership-applications/captcha/challenge - a fresh Altcha challenge
 * (public). Signed and short-lived, so nothing is stored for it.
 */
app.get('/membership-applications/captcha/challenge', challengeRateLimit, async (c) => {
  return c.json(await createAltchaChallenge(), StatusCodes.OK)
})

/**
 * GET /membership-applications/metadata - courses and fields of interest
 * for the form (public, read-only reference data)
 */
app.get('/membership-applications/metadata', async (c) => {
  const metadata = await applicationService.getFormMetadata()
  return c.json(metadata, StatusCodes.OK)
})

/**
 * Everything below is for the portal and requires a current field leader,
 * like the member routes. Registered after the public ones on purpose.
 */
const portal = new Hono()
portal.use('/membership-applications/*', requireFieldLeader())

const idParam = z.object({ id: z.coerce.number().int().positive() })

/**
 * GET /membership-applications - list for the portal (IBAN masked)
 */
portal.get(
  '/membership-applications',
  zValidator('query', z.object({ status: z.enum(['unconfirmed', 'pending', 'accepted', 'rejected']).optional() })),
  async (c) => {
    const { status } = c.req.valid('query')
    const applications = await applicationService.listApplications(status)
    return c.json(applications, StatusCodes.OK)
  }
)

/**
 * GET /membership-applications/count - number of applications waiting
 */
portal.get('/membership-applications/count', async (c) => {
  const pending = await applicationService.countPendingApplications()
  return c.json({ pending }, StatusCodes.OK)
})

/**
 * GET /membership-applications/:id - detail. The board gets the readable
 * IBAN, BIC and signature (audited); field leaders the masked values.
 */
portal.get('/membership-applications/:id', zValidator('param', idParam), async (c) => {
  const { id } = c.req.valid('param')
  const application = await applicationService.getApplicationById(id)

  if (!application) {
    return c.json({ message: 'Application not found' }, StatusCodes.NOT_FOUND)
  }

  const operatorUid = getOperatorUid(c)
  if (!(await isBoardMember(operatorUid))) {
    return c.json(applicationService.maskApplicationDetail(application), StatusCodes.OK)
  }

  const { logApplicationBankDetailsRead } = useAuditLog()
  logApplicationBankDetailsRead(id, operatorUid)
  return c.json(application, StatusCodes.OK)
})

/**
 * GET /membership-applications/:id/pdf - the application for the records
 * (readable IBAN and signature: board only, audited)
 */
portal.get('/membership-applications/:id/pdf', requireBoard(), zValidator('param', idParam), async (c) => {
  const { id } = c.req.valid('param')
  const doc = await pdfService.generateApplicationPdf(id, requestLocale(c))

  const { logApplicationBankDetailsRead } = useAuditLog()
  logApplicationBankDetailsRead(id, getOperatorUid(c))

  return c.body(doc, StatusCodes.OK, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="mitgliedsantrag-${id}.pdf"`,
  })
})

/**
 * POST /membership-applications/:id/accept - create the member
 */
portal.post(
  '/membership-applications/:id/accept',
  zValidator('param', idParam),
  zValidator('json', z.object({ membershipStartDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })),
  async (c) => {
    const { id } = c.req.valid('param')
    const { membershipStartDate } = c.req.valid('json')
    const payload = c.get('jwtPayload') as { sub?: string; name?: string }
    const reviewedBy = payload?.name || getOperatorUid(c)

    const member = await applicationService.acceptApplication(id, membershipStartDate, reviewedBy, requestLocale(c))

    // The applicant's copy of the signed application, as evidence of the
    // mandate - generated and sent in the background
    const locale = requestLocale(c)
    if (member.emailPrivate) {
      const recipient = { id, firstName: member.firstName, emailPrivate: member.emailPrivate }
      void pdfService
        .generateApplicationPdf(id, locale)
        .then((pdf) => sendApplicationReceiptEmail(recipient, pdf, locale))
        .catch((err) =>
          logger.error('Failed to send the applicant their copy', { err: String(err), applicationId: id })
        )
    }

    const { logMemberCreated, logMembershipApplicationAccepted } = useAuditLog()
    const operatorUid = getOperatorUid(c)
    logMemberCreated(member.id, member.membershipNumber || '', operatorUid)
    logMembershipApplicationAccepted(id, member.id, operatorUid)

    return c.json(member, StatusCodes.CREATED)
  }
)

/**
 * POST /membership-applications/:id/reject - reject with a reason
 */
portal.post(
  '/membership-applications/:id/reject',
  zValidator('param', idParam),
  zValidator('json', z.object({ reason: z.string().trim().min(1).max(2000) })),
  async (c) => {
    const { id } = c.req.valid('param')
    const { reason } = c.req.valid('json')
    const payload = c.get('jwtPayload') as { sub?: string; name?: string }
    const reviewedBy = payload?.name || getOperatorUid(c)

    const application = await applicationService.rejectApplication(id, reason, reviewedBy)

    void sendApplicationRejectedEmail(application, reason, requestLocale(c)).catch((err) =>
      logger.error('Failed to send rejection mail', { err: String(err), applicationId: id })
    )

    const { logMembershipApplicationRejected } = useAuditLog()
    logMembershipApplicationRejected(id, getOperatorUid(c))

    return c.json({ message: 'Application rejected' }, StatusCodes.OK)
  }
)

// Resending is a mail to an outside address: keep a slip from turning into a flood
const resendRateLimit = rateLimit({ windowMs: 60_000, max: 10, methods: ['POST'] })

/**
 * POST /membership-applications/:id/resend-confirmation - a new confirmation
 * link for an unconfirmed application (mail lost, link expired). 404 for an
 * unknown id, 409 for any other status, 502 if the mail could not be sent.
 */
portal.post(
  '/membership-applications/:id/resend-confirmation',
  resendRateLimit,
  zValidator('param', idParam),
  async (c) => {
    const { id } = c.req.valid('param')
    const { application, token } = await applicationService.renewConfirmation(id)

    // Awaited, unlike on submit: the admin has to learn that it failed
    try {
      await sendConfirmationMail(application, token, requestLocale(c))
    } catch (err) {
      logger.error('Failed to resend application confirmation mail', { err: String(err), applicationId: id })
      return c.json({ message: 'Confirmation mail could not be sent' }, StatusCodes.BAD_GATEWAY)
    }

    const { logMembershipApplicationConfirmationResent } = useAuditLog()
    logMembershipApplicationConfirmationResent(id, getOperatorUid(c))

    return c.json({ message: 'Confirmation mail sent' }, StatusCodes.OK)
  }
)

/**
 * DELETE /membership-applications/:id - remove an application for good
 */
portal.delete('/membership-applications/:id', zValidator('param', idParam), async (c) => {
  const { id } = c.req.valid('param')
  await applicationService.deleteApplication(id)

  const { logMembershipApplicationDeleted } = useAuditLog()
  logMembershipApplicationDeleted(id, getOperatorUid(c))

  return c.json({ message: 'Application deleted' }, StatusCodes.OK)
})

app.route('/', portal)
