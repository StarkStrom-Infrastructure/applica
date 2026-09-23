import { Hono } from 'hono'
import { z } from 'zod'
import { zValidator } from '@hono/zod-validator'
import { StatusCodes } from 'http-status-codes'
import { logger } from '../common/logger'
import { rateLimit } from '../middleware/rateLimit'
import { requireFieldLeader, getOperatorUid } from '../middleware/auth'
import * as pdfService from '../services/pdfService'
import { useAuditLog } from '../services/auditLog'
import * as applicationService from '../services/membershipApplicationService'
import {
  InsertMembershipApplication,
  ConfirmMembershipApplication,
} from '../models/membershipApplication'
import {
  sendApplicationConfirmationEmail,
  sendApplicationBoardNotification,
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

// At most 5 applications per IP per hour ...
const submitRateLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 5, methods: ['POST'] })
// ... and 20 attempts per hour to guess a confirmation token
const confirmRateLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 20, methods: ['GET'] })

function clientIp(c: { req: { header: (name: string) => string | undefined } }): string | undefined {
  return (
    c.req.header('x-forwarded-for') ||
    c.req.header('x-real-ip') ||
    c.req.header('cf-connecting-ip') ||
    undefined
  )
}

function requestLocale(c: { req: { header: (name: string) => string | undefined } }): 'en' | 'de' {
  return c.req.header('x-locale') === 'en' ? 'en' : 'de'
}

/**
 * POST /membership-applications - submit the form (public)
 */
app.post(
  '/membership-applications',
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

    // Same answer either way: the form must not reveal who already applied
    const open = await applicationService.countOpenApplicationsForEmail(data.emailPrivate)
    if (open >= 3) {
      logger.warn('Membership application throttled: too many open applications for this address')
      return c.json({ message: 'Application received' }, StatusCodes.ACCEPTED)
    }

    const { application, token } = await applicationService.createApplication(data, ip)

    const confirmationLink = `${apiBaseUrl()}/membership-applications/confirm?token=${encodeURIComponent(token)}`
    try {
      await sendApplicationConfirmationEmail(
        application.emailPrivate,
        application.firstName,
        confirmationLink,
        CONFIRMATION_VALID_DAYS,
        requestLocale(c)
      )
    } catch (err) {
      // The application is stored; a failed mail must not lose it
      logger.error('Failed to send application confirmation mail', {
        err: String(err),
        applicationId: application.id,
      })
    }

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

    try {
      await sendApplicationBoardNotification(application, requestLocale(c))
    } catch (err) {
      logger.error('Failed to notify the board about an application', {
        err: String(err),
        applicationId: application.id,
      })
    }

    const { logMembershipApplicationConfirmed } = useAuditLog()
    logMembershipApplicationConfirmed(application.id)

    return c.redirect(`${frontendBaseUrl()}/mitgliedsantrag/bestaetigt?status=ok`, StatusCodes.SEE_OTHER)
  }
)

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

    try {
      await sendApplicationRejectedEmail(application, reason, requestLocale(c))
    } catch (err) {
      logger.error('Failed to send rejection mail', { err: String(err), applicationId: id })
    }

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
