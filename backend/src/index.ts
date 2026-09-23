import { Hono } from 'hono';
// removed hono logger import to avoid name collision with app logger
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { prettyJSON } from 'hono/pretty-json';
import { fields, courses, auth, ldapUser, members, metadata, membershipApplications } from './routes';
import { limitBodySize } from './middleware/limitBodySize'
import { requestIdMiddleware } from './middleware/requestId'
import { HTTPException } from 'hono/http-exception';
import { rateLimit } from './middleware/rateLimit'
import { ReasonPhrases, StatusCodes } from 'http-status-codes';
import { ZodError } from 'zod';

// Ensure JWT secret is set in production; warn in development
const JWT_SECRET = process.env['JWT_SECRET']
import { logger as appLogger } from './common/logger'
import { assertEncryptionKey } from './common/crypto'
import { encryptPlaintextBankDetails } from './services/memberService'
import { authMode, oidcEnabled, oidcConfig } from './auth/oidc'
import { startRetentionJob } from './services/retention'

// Bank details of membership applications are encrypted with this key; a
// missing or malformed one must fail at startup, not on the first application
try {
  assertEncryptionKey()
} catch (err) {
  if (process.env['NODE_ENV'] === 'production') {
    appLogger.error('DATA_ENCRYPTION_KEY is invalid', { err: String(err) })
    process.exit(1)
  } else {
    appLogger.warn('DATA_ENCRYPTION_KEY is not set. Membership applications will fail.', { err: String(err) })
  }
}

if (!JWT_SECRET) {
  if (process.env['NODE_ENV'] === 'production') {
    appLogger.error('JWT_SECRET must be set in production environment')
    process.exit(1)
  } else {
    appLogger.warn('JWT_SECRET is not set. Protected routes will reject requests if used.');
  }
}

// Warn if LDAP traffic isn't encrypted in production (credentials/binds would travel in cleartext).
// Either implicit TLS (ldaps://) or STARTTLS (LDAP_START_TLS=true) satisfies this.
if (
  process.env['NODE_ENV'] === 'production' &&
  !process.env['LDAP_URL']?.startsWith('ldaps://') &&
  process.env['LDAP_START_TLS'] !== 'true'
) {
  appLogger.error('LDAP_URL is not using ldaps:// and LDAP_START_TLS is not set in production; LDAP traffic (including bind passwords) will be sent in cleartext')
}

// One-off: encrypts bank details that are still in the old plaintext
// columns. Idempotent, runs until those columns are dropped.
encryptPlaintextBankDetails().catch((err) =>
  appLogger.error('Failed to encrypt existing bank details', { err: String(err) })
)

// Deletes membership applications that were never confirmed or were
// rejected long ago (docs/6-membership-application.md)
startRetentionJob()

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

const app = new Hono().basePath('/api');

// Limit request body size - increased for CSV imports
const FRONTEND_ORIGINS = (process.env['FRONTEND_ORIGIN'] || 'http://localhost:3000')
  .split(',')
  .map((s) => s.trim())

// CORS: Allow no-origin requests (curl, server-to-server, non-browser clients)
// Set ALLOW_NO_ORIGIN=false in production if you want to restrict to browsers only
const ALLOW_NO_ORIGIN = process.env['ALLOW_NO_ORIGIN'] !== 'false'

// Log configured origins at startup to aid debugging in production
appLogger.info('Configured FRONTEND_ORIGIN(s)', { FRONTEND_ORIGINS })
appLogger.info('CORS no-origin requests', { allowed: ALLOW_NO_ORIGIN })
app.use(
  // attach request id early for correlation
  requestIdMiddleware(),
  limitBodySize(50 * 1024 * 1024), // 50MB limit for CSV imports
  // Use structured logger middleware that proxies to console
  async (c, next) => {
    // simple request logging
    appLogger.info('incoming request', { method: c.req.method, url: c.req.url })
    return next()
  },
  secureHeaders(),
  // Add a strict CSP header in production
  async (c, next) => {
    if (process.env['NODE_ENV'] === 'production') {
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
    allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'x-request-id', 'x-locale'],
    credentials: true,
  })
)

// Apply rate limiting middleware to all HTTP methods
app.use('*', rateLimit({ windowMs: 60_000, max: 60 }))

// The public application routes are mounted first on purpose: the protected
// sub-apps register their auth middleware on '/*' without a base path, so it
// would also catch anything mounted after them.
app.route('/', membershipApplications.app);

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

export default {
  port: 8080,
  fetch: app.fetch,
};