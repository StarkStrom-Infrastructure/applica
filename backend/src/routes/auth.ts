// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { Login } from '../models/auth'
import { getLdapClient, createLdapClient, ldapConfig, safeUnbind } from '../ldap'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { logger } from '../common/logger'
import { escapeLdapFilter } from '../common/util'
import { useAuditLog } from '../services/auditLog'
import { signToken } from '../common/jwt'
import { loginFailureLimit } from '../common/loginFailures'
import { isTrustedAddress, rateLimitKey } from '../common/trustedNetworks'
import { rateLimit } from '../middleware/rateLimit'
import { limitBodySize } from '../middleware/limitBodySize'
import { requireAuth } from '../middleware/auth'
import { clientIp, trustProxy } from '../common/clientIp'
import { setCookie, deleteCookie, getCookie } from 'hono/cookie'
import {
  oidcConfig,
  oidcEnabled,
  ldapLoginEnabled,
  buildAuthorizationUrl,
  completeLogin,
  sealHandshake,
  openHandshake,
  memberMfaRequired,
  provesMfa,
  HANDSHAKE_COOKIE,
  HANDSHAKE_MAX_AGE_SECONDS,
} from '../auth/oidc'
import { isPortalUser, isMember, isBoardMember, memberSelfServiceEnabled, MEMBER_ROLE } from '../middleware/auth'
import { getConfig } from '../config'

export const app = new Hono().basePath('/auth')

/** Public address of the portal, for the redirects of the OIDC flow */
const frontendUrl = (): string => getConfig().http.frontendUrl

// Stricter limit on login to slow down credential brute-forcing
// Guessing passwords is the thing this stops, so it stays tight. A board
// sharing one address should be listed in RATE_LIMIT_TRUSTED_NETWORKS
// rather than have this raised.
app.use(
  '/login',
  rateLimit({
    windowMs: 60_000,
    max: getConfig().rateLimit.login,
    methods: ['POST'],
  })
)
// Open without a session: the 50 MB of the CSV import have no business here
app.use('/login', limitBodySize(16 * 1024))

/** What the login page needs to know before showing anything */
app.get('/methods', (c) =>
  c.json(
    {
      password: ldapLoginEnabled(),
      oidc: oidcEnabled(),
      oidcLabel: (oidcEnabled() && getConfig().auth.oidc?.buttonLabel) || null,
      memberSelfService: memberSelfServiceEnabled(),
    },
    StatusCodes.OK
  )
)

/**
 * GET /auth/oidc/login - send the browser to the identity provider.
 * State and PKCE verifier ride along in a short-lived encrypted cookie.
 */
app.get('/oidc/login', async (c) => {
  if (!oidcEnabled()) {
    return c.json({ message: 'OIDC login is not enabled' }, StatusCodes.NOT_FOUND)
  }

  try {
    const { url, handshake } = await buildAuthorizationUrl()

    setCookie(c, HANDSHAKE_COOKIE, sealHandshake(handshake), {
      httpOnly: true,
      sameSite: 'Lax',
      secure: getConfig().isProduction,
      path: '/',
      maxAge: HANDSHAKE_MAX_AGE_SECONDS,
    })

    return c.redirect(url, StatusCodes.SEE_OTHER)
  } catch (err) {
    logger.error('Could not start the OIDC login', { err: String(err) })
    return c.redirect(`${frontendUrl()}/login?error=oidc_unavailable`, StatusCodes.SEE_OTHER)
  }
})

/**
 * GET /auth/oidc/callback - the provider sends the browser back here. On
 * success the portal's own token is set as a cookie and the browser goes to
 * the portal; the field leader check stays with LDAP, as for a password
 * login.
 */
app.get('/oidc/callback', async (c) => {
  if (!oidcEnabled()) {
    return c.json({ message: 'OIDC login is not enabled' }, StatusCodes.NOT_FOUND)
  }

  const { logAuthenticationAttempt, logAccessDenied } = useAuditLog()
  const sealed = getCookie(c, HANDSHAKE_COOKIE)
  const handshake = sealed ? openHandshake(sealed) : null
  deleteCookie(c, HANDSHAKE_COOKIE, { path: '/' })

  if (!handshake) {
    return c.redirect(`${frontendUrl()}/login?error=oidc_state`, StatusCodes.SEE_OTHER)
  }

  let identity
  try {
    // Behind a proxy c.req.url is the internal http URL; openid-client derives redirect_uri from it, so use the configured one
    const callbackUrl = new URL(oidcConfig().redirectUri)
    callbackUrl.search = new URL(c.req.url).search
    identity = await completeLogin(callbackUrl, handshake)
  } catch (err) {
    logger.warn('OIDC callback failed', { err: String(err) })
    logAuthenticationAttempt('unknown', false, 'OIDC callback failed')
    return c.redirect(`${frontendUrl()}/login?error=oidc_failed`, StatusCodes.SEE_OTHER)
  }

  // Portal users (field leaders, board) as before, re-checked on every
  // request. With self-service on, club members get a token that only
  // /api/me accepts (role claim).
  let role: string | undefined
  if (!(await isPortalUser(identity.username))) {
    if (!memberSelfServiceEnabled() || !(await isMember(identity.username))) {
      logAccessDenied(identity.username, '/auth/oidc/callback', 'User is not a field leader')
      return c.redirect(`${frontendUrl()}/login?error=not_allowed`, StatusCodes.SEE_OTHER)
    }

    if (memberMfaRequired() && !provesMfa(identity)) {
      logAccessDenied(identity.username, '/auth/oidc/callback', 'Member login without two-factor authentication')
      return c.redirect(`${frontendUrl()}/login?error=mfa_required`, StatusCodes.SEE_OTHER)
    }

    role = MEMBER_ROLE
  }

  const secret = getConfig().jwtSecret
  if (!secret) {
    logger.error('JWT_SECRET missing while completing the OIDC login')
    return c.redirect(`${frontendUrl()}/login?error=server`, StatusCodes.SEE_OTHER)
  }

  const token = await signToken(
    {
      sub: identity.username,
      name: identity.name,
      ...(role ? { role } : {}),
      // Same lifetime as a password login
      exp: Math.floor(Date.now() / 1000) + 30 * 60,
    },
    secret
  )

  // The same cookie the frontend reads for its Authorization header, so it
  // deliberately isn't httpOnly
  setCookie(c, 'jwtToken', token, {
    sameSite: 'Lax',
    secure: getConfig().isProduction,
    path: '/',
    maxAge: 30 * 60,
    ...(getConfig().http.cookieDomain ? { domain: getConfig().http.cookieDomain } : {}),
  })

  logAuthenticationAttempt(identity.username, true, 'Successful OIDC login')
  return c.redirect(`${frontendUrl()}${role === MEMBER_ROLE ? '/my-data' : '/members'}`, StatusCodes.SEE_OTHER)
})

const loginAttempt = loginFailureLimit(getConfig().rateLimit.loginAccountFailures, 15 * 60_000)

// One answer for every refused password login: an unknown name, a wrong
// password and an account without access look the same
const wrongCredentials = (): HTTPException =>
  new HTTPException(StatusCodes.UNAUTHORIZED, { message: 'Username or password is incorrect' })

// A rejected body gets the same answer as wrong credentials, not the schema's issues
app.post('/login', zValidator('json', Login, (result, c) => {
  if (!result.success) {
    return c.json({ message: 'Invalid username or password' }, StatusCodes.BAD_REQUEST)
  }
}), async (c) => {
  if (!ldapLoginEnabled()) {
    return c.json({ message: 'Password login is disabled' }, StatusCodes.NOT_FOUND)
  }

  const req = c.req.valid('json')
  let ldapAdmin
  try {
    ldapAdmin = await getLdapClient()
  } catch (err) {
    // LDAP backend unavailable
    logger.error('LDAP unavailable for login', { err: String(err) })
    throw new HTTPException(StatusCodes.SERVICE_UNAVAILABLE, {
      message: 'Authentication service unavailable',
    })
  }

  try {
    // Search for a user with the specified username (escaped to prevent LDAP injection)
    const { searchEntries: userEntries } = await ldapAdmin.search(
      `${ldapConfig.peopleOu},${ldapConfig.baseDn}`,
      {
        scope: 'sub',
        filter: `(uid=${escapeLdapFilter(req.userName)})`,
        attributes: ['dn', 'cn', 'uid'],
      }
    )

    // The session carries the uid as stored, not as typed: the directory also
    // matches other spellings (case, surrounding blanks), the checks behind
    // the token compare strings
    const stored = userEntries[0]?.['uid']
    const uid = String(Array.isArray(stored) ? stored[0] : (stored ?? req.userName))

    // Unknown names are counted too, or the limit would tell which exist
    const ip = clientIp(c)
    const attempt = loginAttempt(uid.normalize('NFKC').trim().toLowerCase(), rateLimitKey(ip ?? 'unknown'))
    // Without TRUST_PROXY everybody behind a proxy shares one address, and the
    // failures of one person would refuse all others
    if (!attempt.allowed && trustProxy() && ip && !isTrustedAddress(ip)) {
      throw new HTTPException(StatusCodes.TOO_MANY_REQUESTS, {
        message: 'Too many failed sign-ins for this account, please try again later',
      })
    }

    // No user with username found
    if (!userEntries[0]) {
      throw wrongCredentials()
    }

    // Do a LDAP bind to verify the users password
    const ldapUser = await createLdapClient()
    try {
      await ldapUser.bind(userEntries[0].dn, req.password)
    } finally {
      await safeUnbind(ldapUser)
    }

    // Create payload before checking field leader
    const payload = {
      sub: uid,
      name: userEntries[0]['cn'],
      // Token expires in 30 minutes
      exp: Math.floor(Date.now() / 1000) + 30 * 60,
    }

    // Check if the user is a field leader and therefore
    // has access to protected routes and the dashboard
    // Not a field leader and not on the board
    if (!(await isPortalUser(payload.sub))) {
      // Log access denied for audit trail
      const { logAccessDenied } = useAuditLog()
      logAccessDenied(uid, '/auth/login', 'User is not a field leader', clientIp(c))
      
      throw wrongCredentials()
    }

    attempt.succeeded()

    // Log successful authentication for audit trail
    const { logAuthenticationAttempt } = useAuditLog()
    logAuthenticationAttempt(uid, true, 'Successful login', clientIp(c))

    return c.json({
      // isBoard only steers the UI (hides bank inputs); the routes check the group themselves
      user: { ...payload, isBoard: await isBoardMember(payload.sub).catch(() => false) },
      token: await signToken(payload, getConfig().jwtSecret as string),
    })
  } catch (err) {
    if (err instanceof HTTPException) {
      // Log failed authentication for audit trail
      const { logAuthenticationAttempt } = useAuditLog()
      const reason = err.message || 'Unknown error'
      logAuthenticationAttempt(req.userName, false, reason, clientIp(c))
      throw err
    }

    logger.warn('Authentication failed', { err: String(err) })

    // Log failed authentication for audit trail
    const { logAuthenticationAttempt } = useAuditLog()
    logAuthenticationAttempt(req.userName, false, 'LDAP error', clientIp(c))

    // For LDAP specific errors we return a generic unauthorized to avoid leaking details
    throw wrongCredentials()
  } finally {
    await safeUnbind(ldapAdmin)
  }
})

// Also for member tokens: the frontend asks who it is dealing with
app.use('*', requireAuth({ allowMember: true }))

app.get('/verify', async (c) => {
  const user = c.get('jwtPayload') as { sub?: string; role?: string }
  const isBoard = user.role !== MEMBER_ROLE && !!user.sub && (await isBoardMember(user.sub).catch(() => false))

  return c.json({
    user: { ...user, isBoard },
  })
})
