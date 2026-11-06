import type { Context, Next } from 'hono'
import { jwt } from 'hono/jwt'
import { env } from 'hono/adapter'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { getLdapClient, ldapConfig, safeUnbind } from '../ldap'
import { escapeLdapFilter } from '../common/util'
import { logger } from '../common/logger'

/**
 * Require a valid JWT on the request. Reads JWT_SECRET per-request instead of at
 * module load, so a missing secret fails the request (500) instead of crashing
 * the whole process at import time regardless of NODE_ENV.
 */
export function requireAuth(): (c: Context, next: Next) => Promise<Response | void> {
  return async (c: Context, next: Next) => {
    const secret = env<{ JWT_SECRET: string }>(c).JWT_SECRET

    if (!secret) {
      logger.error('JWT_SECRET missing in environment for protected route')
      return c.json({ message: 'Server misconfigured' }, StatusCodes.INTERNAL_SERVER_ERROR)
    }

    const jwtMiddleware = jwt({ secret, alg: 'HS256' })
    return jwtMiddleware(c, next)
  }
}

/**
 * Is this LDAP uid currently in the field-leader group? Used by the
 * middleware below on every request, and once by the OIDC callback.
 */
export async function isFieldLeader(uid: string): Promise<boolean> {
  return isGroupMember(ldapConfig.fieldLeaderDn, uid)
}

/** May this uid use the portal? Field leaders, and the board even outside that group. */
export async function isPortalUser(uid: string): Promise<boolean> {
  return (await isFieldLeader(uid)) || (await isBoardMember(uid))
}

/** Is this LDAP uid in the board group? False when no board group is configured. */
export async function isBoardMember(uid: string): Promise<boolean> {
  return ldapConfig.boardDn ? isGroupMember(ldapConfig.boardDn, uid) : false
}

async function isGroupMember(groupDn: string, uid: string): Promise<boolean> {
  let ldapClient
  try {
    ldapClient = await getLdapClient()

    const { searchEntries: groupEntries } = await ldapClient.search(groupDn, {
      scope: 'base',
      filter: `(memberuid=${escapeLdapFilter(uid)})`,
      attributes: ['cn'],
    })

    return groupEntries.length > 0
  } finally {
    await safeUnbind(ldapClient)
  }
}

/**
 * Require the authenticated user to currently be a member of the LDAP
 * field-leader group. Re-checks group membership on every request (not just
 * at login) so a user removed from the group is denied immediately instead of
 * only after their token expires.
 */
export function requireFieldLeader(): (c: Context, next: Next) => Promise<Response | void> {
  const authMiddleware = requireAuth()

  return async (c: Context, next: Next) => {
    return authMiddleware(c, async () => {
      const payload = c.get('jwtPayload')
      if (!payload) {
        throw new HTTPException(StatusCodes.UNAUTHORIZED, {
          message: 'Authentication required',
        })
      }

      try {
        if (!(await isPortalUser(getOperatorUid(c)))) {
          throw new HTTPException(StatusCodes.FORBIDDEN, {
            message: 'Only field leaders can perform this action',
          })
        }

        await next()
      } catch (err) {
        if (err instanceof HTTPException) throw err
        logger.error('Field leader check failed', { err: String(err) })
        throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
          message: 'Authorization check failed',
        })
      }
    })
  }
}

/**
 * Require the authenticated user to currently be in the LDAP board group,
 * re-checked per request like requireFieldLeader.
 */
export function requireBoard(): (c: Context, next: Next) => Promise<Response | void> {
  const authMiddleware = requireAuth()

  return async (c: Context, next: Next) => {
    return authMiddleware(c, async () => {
      try {
        if (!(await isBoardMember(getOperatorUid(c)))) {
          throw new HTTPException(StatusCodes.FORBIDDEN, {
            message: 'Only the board can perform this action',
          })
        }

        await next()
      } catch (err) {
        if (err instanceof HTTPException) throw err
        logger.error('Board check failed', { err: String(err) })
        throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
          message: 'Authorization check failed',
        })
      }
    })
  }
}

/**
 * Extract the operator's LDAP uid (JWT `sub` claim) from the request context,
 * falling back to 'system' for internal/background calls made without a token.
 */
export function getOperatorUid(c: Context): string {
  return (c.get('jwtPayload') as { sub?: string } | undefined)?.sub || 'system'
}
