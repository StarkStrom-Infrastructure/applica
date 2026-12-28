// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
import { configWarnings } from './checkConfig'
import { Hono } from 'hono';
// removed hono logger import to avoid name collision with app logger
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { prettyJSON } from 'hono/pretty-json';
import { fields, courses, auth, ldapUser, members, metadata, membershipApplications, dunning, me, auditLog, health, publicSettings, sepa, slack, instructions, groups } from './routes';
import { limitBodySize } from './middleware/limitBodySize'
import { requestIdMiddleware } from './middleware/requestId'
import { requestLog } from './middleware/requestLog'
import { HTTPException } from 'hono/http-exception';
import { rateLimit } from './middleware/rateLimit'
import { ReasonPhrases, StatusCodes } from 'http-status-codes';
import { ZodError } from 'zod';

import { logger as appLogger } from './common/logger'
import { getConfig } from './config'
import { publishedDataKeyWarning } from './common/publishedSecrets'
import { verifyMailServer } from './services/emailService'
import { authMode, oidcEnabled, oidcConfig } from './auth/oidc'
import { checkLegalTexts } from './services/legalTexts'
import { startRetentionJob } from './services/retention'
import { startAuthentikRecoveryWorker } from './services/authentikRecovery'
import { startSlackJob } from './services/slackReport'
import { closeDb } from './db/db'
import { flushAuditLog } from './services/auditLog'
import { createShutdown } from './shutdown'
import { resumePrenotifications, stopPrenotifyWorkers } from './services/sepaRuns'
import { captchaEnabled, captchaProvider, createAltchaChallenge } from './common/captcha'

// The environment was validated by ./checkConfig, the first import
const config = getConfig()
for (const warning of configWarnings) appLogger.warn(warning)

// Without it every visitor shares the proxy's address: rate limits and the
// audit log would see one client
if (config.isProduction && !config.http.trustProxy) {
  appLogger.warn('TRUST_PROXY is not true in production; behind a reverse proxy all clients appear with its address')
}

// Warn if LDAP traffic isn't encrypted in production (credentials/binds would travel in cleartext).
// Either implicit TLS (ldaps://) or STARTTLS (LDAP_START_TLS=true) satisfies this.
if (config.isProduction && !config.ldap.url.startsWith('ldaps://') && !config.ldap.startTls) {
  appLogger.error('LDAP_URL is not using ldaps:// and LDAP_START_TLS is not set in production; LDAP traffic (including bind passwords) will be sent in cleartext')
}

const dataKeyWarning = config.isProduction ? publishedDataKeyWarning(config.dataEncryptionKey) : null
if (dataKeyWarning) appLogger.error(dataKeyWarning)

// Deletes membership applications that were never confirmed or were
// rejected long ago (docs/6-membership-application.md)
const retentionTimer = startRetentionJob()

// Sends the welcome mail of new members once authentik knows them
// (only when AUTHENTIK_URL and AUTHENTIK_TOKEN are set)
const recoveryTimer = startAuthentikRecoveryWorker()
// Daily read of the Slack member list for the board's comparison (only with SLACK_BOT_TOKEN)
const slackTimer = startSlackJob()
// Mails of a run that a restart interrupted go on (docs/8-sepa.md)
resumePrenotifications().catch((err: unknown) => appLogger.error('SEPA resume failed', { err: String(err) }))

// Logs an error for stored declarations versions without texts (also in /api/ready)
void checkLegalTexts().catch((err) => appLogger.warn('Could not check the legal texts against the applications', { err: String(err) }))

// Reports in the log whether the mail server answers at all
void verifyMailServer()

// Fail at startup, not at the first login attempt
if (oidcEnabled()) {
  try {
    const cfg = oidcConfig()
    appLogger.info('OIDC login enabled', { mode: authMode(), issuer: cfg.issuer, redirectUri: cfg.redirectUri })
  } catch (err) {
    appLogger.error('OIDC login is misconfigured', { err: String(err) })
    process.exit(1)
  }
}

// Same for the captcha in front of the public application form: a provider
// without its keys must not first show up as a form nobody can submit
if (captchaEnabled()) {
  const provider = captchaProvider()

  if (provider === 'altcha') {
    try {
      await createAltchaChallenge()
    } catch (err) {
      appLogger.error('Altcha captcha is misconfigured', { err: String(err) })
      process.exit(1)
    }
  }

  appLogger.info('Captcha enabled for the public application form', { provider })
}

const app = new Hono().basePath('/api');

// Limit request body size - increased for CSV imports
const MAX_BODY_BYTES = 50 * 1024 * 1024

const FRONTEND_ORIGINS = config.http.frontendOrigins

// CORS headers for requests without an Origin (curl, server-to-server). Not an
// access control: with ALLOW_NO_ORIGIN=false they are still served.
const ALLOW_NO_ORIGIN = config.http.allowNoOrigin

// Log configured origins at startup to aid debugging in production
appLogger.info('Configured FRONTEND_ORIGIN(s)', { FRONTEND_ORIGINS })
appLogger.info('CORS no-origin requests', { allowed: ALLOW_NO_ORIGIN })
app.use(
  // attach request id early for correlation
  requestIdMiddleware(),
  limitBodySize(MAX_BODY_BYTES), // 50MB limit for CSV imports
  // One line per request, secret query parameters masked
  requestLog(),
  // The portal is another origin and embeds the logo; secureHeaders() below
  // would answer same-origin, so this runs after it
  async (c, next) => {
    await next()
    if (c.req.path === '/api/public/logo') c.res.headers.set('Cross-Origin-Resource-Policy', 'cross-origin')
  },
  secureHeaders(),
  // Add a strict CSP header in production
  async (c, next) => {
    if (config.isProduction) {
      c.header(
        'Content-Security-Policy',
        "default-src 'self'; frame-ancestors 'none'; base-uri 'self'"
      )
    }

    return next()
  },
  prettyJSON(),
  // Restrict allowed origins to configured frontend origin(s)
  cors({
    origin: (origin) => {
      // Allow no-origin requests (curl, server-to-server) if ALLOW_NO_ORIGIN is true
      if (!origin) return ALLOW_NO_ORIGIN ? origin : null
      // With credentials: true, return the origin string if allowed, null otherwise
      return FRONTEND_ORIGINS.includes(origin) ? origin : null
    },
    allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
    allowHeaders: ['Content-Type', 'Authorization', 'x-request-id', 'x-locale'],
    credentials: true,
  })
)

// Liveness and readiness (docs/5-deployment.md): before the rate limit, a
// monitor polling them must not be locked out. /ready caches its result.
app.route('/', health.app)
app.route('/', publicSettings.app)

// Apply rate limiting middleware to all HTTP methods
// Tunable because it depends on the deployment: a club of 500 behind one
// office NAT needs more headroom than the default, and the browser tests
// drive the whole portal from a single address
app.use(
  '*',
  rateLimit({
    windowMs: config.rateLimit.windowMs,
    max: config.rateLimit.max,
  })
)

// The public application routes are mounted first on purpose: the protected
// sub-apps register their auth middleware on '/*' without a base path, so it
// would also catch anything mounted after them.
app.route('/', membershipApplications.app);
// Same reason: the board check must not sit behind the field-leader catch-all
app.route('/', dunning.app);
app.route('/', sepa.app);
app.route('/', slack.app);
// Board only as well, and it must not sit behind the field-leader catch-all
app.route('/', auditLog.app);
// Portal users only, then checked per group; scoped to /groups, so before the catch-all
app.route('/', groups.app);
// Member self-service: same reason, the field-leader catch-all must not see it
app.route('/', instructions.app);
app.route('/', me.app);

app.route('/', fields.app);
app.route('/', courses.app);
app.route('/', auth.app);
app.route('/', ldapUser.app);
app.route('/', members.app);
app.route('/', metadata.app);

app.notFound((c) => c.json({ message: 'Not Found' }, StatusCodes.NOT_FOUND));

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ message: err.message }, err.status);
  } else if (err instanceof ZodError) {
    const formatted = err.issues.map((e) => ({
      path: e.path.join('.'),
      message: e.message,
      code: e.code,
    }))
    appLogger.warn('Validation error', { errors: formatted })
    return c.json(
      { message: 'Validation error', errors: formatted },
      StatusCodes.BAD_REQUEST
    );
  } else {
    appLogger.error('Internal server error', { err: String(err) })

    return c.json(
      { message: ReasonPhrases.INTERNAL_SERVER_ERROR },
      StatusCodes.INTERNAL_SERVER_ERROR
    );
  }
});

const server = Bun.serve({
  port: 8080,
  fetch: app.fetch,
  // Enforced by Bun before a single byte reaches the app. limitBodySize()
  // only reads Content-Length, which a chunked request simply omits - this
  // is what actually caps the body.
  maxRequestBodySize: MAX_BODY_BYTES,
})

const shutdown = createShutdown({
  timers: [retentionTimer, recoveryTimer, slackTimer],
  server,
  // Audit entries still being written go in first (at most 3 s), then the pools close
  closeDb: async () => {
    // Running SEPA mail workers stop between two mails (10 s), then hand their run back
    await stopPrenotifyWorkers(10_000).catch((err: unknown) => appLogger.error('Stopping SEPA workers failed', { err: String(err) }))
    await Promise.race([flushAuditLog(), new Promise((resolve) => setTimeout(resolve, 3_000))])
    await closeDb()
  },
  exit: (code) => process.exit(code),
})
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))
