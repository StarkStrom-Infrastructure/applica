import { Hono } from 'hono'
import { z } from 'zod'
import { zValidator } from '@hono/zod-validator'
import { StatusCodes } from 'http-status-codes'
import { logger } from '../common/logger'
import { rateLimit } from '../middleware/rateLimit'
import { limitBodySize } from '../middleware/limitBodySize'
import { clientIp } from '../common/clientIp'
import { requireFieldLeader, getOperatorUid } from '../middleware/auth'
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

/**
 * The public membership application form. These are the only routes that
 * work without a login, so they are rate limited more tightly than the rest
 * of the API and never reveal whether an address already applied.
 */
export const app = new Hono()

const CONFIRMATION_VALID_DAYS = 7

// The global limit is 50 MB for CSV imports; nobody needs that to send an
// application, and this route is the only one open without a login
const publicBodyLimit = limitBodySize(1024 * 1024)

const HOUR = 60 * 60 * 1000

// Applications per address per hour. The default suits a form reached from
// the internet; a club where everyone registers from the same wifi should
// raise it, or list that network in RATE_LIMIT_TRUSTED_NETWORKS.
const submitRateLimit = rateLimit({
  windowMs: HOUR,
  max: Number(process.env['APPLICATION_RATE_LIMIT'] || 5),
  methods: ['POST'],
})
// Attempts per hour to guess a confirmation token
const confirmRateLimit = rateLimit({
  windowMs: HOUR,
  max: Number(process.env['APPLICATION_CONFIRM_RATE_LIMIT'] || 20),
  methods: ['GET'],
})
// Challenges are cheap to hand out but not free: a widget asks for one per
// visit, a reload gets another
const challengeRateLimit = rateLimit({
  windowMs: HOUR,
  max: Number(process.env['CAPTCHA_CHALLENGE_RATE_LIMIT'] || 60),
  methods: ['GET'],
})

function requestLocale(c: { req: { header: (name: string) => string | undefined } }): 'en' | 'de' {
  return c.req.header('x-locale') === 'en' ? 'en' : 'de'
}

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

    // Same answer either way: the form must not reveal who already applied
    const open = await applicationService.countOpenApplicationsForEmail(data.emailPrivate)
    if (open >= 3) {
      logger.warn('Membership application throttled: too many open applications for this address')
      return c.json({ message: 'Application received' }, StatusCodes.ACCEPTED)
    }

    const { application, token } = await applicationService.createApplication(data, ip)

    const confirmationLink = `${apiBaseUrl()}/membership-applications/confirm?token=${encodeURIComponent(token)}`
    // Sent in the background on purpose: the application is stored, and a
    // slow or unreachable mail server must not hold the form open
    void sendApplicationConfirmationEmail(
      application.emailPrivate,
      application.firstName,
      confirmationLink,
      CONFIRMATION_VALID_DAYS,
      requestLocale(c)
    ).catch((err) =>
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
 * GET /membership-applications/confirm?token=... - the link from the mail
 * (public). Redirects to the portal either way, so the browser shows a page
 * instead of JSON.
 */
app.get(
  '/membership-applications/confirm',
  confirmRateLimit,
  zValidator('query', ConfirmMembershipApplication, (result, c) =>
    result.success ? undefined : c.redirect(`${frontendBaseUrl()}/mitgliedsantrag/bestaetigt?status=invalid`, StatusCodes.SEE_OTHER)
  ),
  async (c) => {
    const { token } = c.req.valid('query')
    const application = await applicationService.confirmApplication(token)

    if (!application) {
      return c.redirect(`${frontendBaseUrl()}/mitgliedsantrag/bestaetigt?status=invalid`, StatusCodes.SEE_OTHER)
    }

    // Also in the background: the applicant should see their confirmation
    // page immediately
    void sendApplicationBoardNotification(application, requestLocale(c)).catch((err) =>
      logger.error('Failed to notify the board about an application', {
        err: String(err),
        applicationId: application.id,
      })
    )

    const { logMembershipApplicationConfirmed } = useAuditLog()
    logMembershipApplicationConfirmed(application.id)

    return c.redirect(`${frontendBaseUrl()}/mitgliedsantrag/bestaetigt?status=ok`, StatusCodes.SEE_OTHER)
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
 * GET /membership-applications/:id - detail, with readable bank details
 */
portal.get('/membership-applications/:id', zValidator('param', idParam), async (c) => {
  const { id } = c.req.valid('param')
  const application = await applicationService.getApplicationById(id)

  if (!application) {
    return c.json({ message: 'Application not found' }, StatusCodes.NOT_FOUND)
  }

  return c.json(application, StatusCodes.OK)
})

/**
 * GET /membership-applications/:id/pdf - the application for the records
 */
portal.get('/membership-applications/:id/pdf', zValidator('param', idParam), async (c) => {
  const { id } = c.req.valid('param')
  const doc = await pdfService.generateApplicationPdf(id, requestLocale(c))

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
    logMemberCreated(member.id, member.membershipNumber || '', member.firstName, member.lastName, operatorUid)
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
