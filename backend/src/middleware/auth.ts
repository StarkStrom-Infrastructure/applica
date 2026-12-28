// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Context, Next } from 'hono'
import { jwt } from 'hono/jwt'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { ldapConfig } from '../ldap'
import { withLdap } from '../withLdap'
import { escapeLdapFilter } from '../common/util'
import { jwtVerification } from '../common/jwt'
import { logger } from '../common/logger'
import { getConfig } from '../config'

/**
 * Require a valid JWT on the request. Reads JWT_SECRET per-request instead of at
 * module load, so a missing secret fails the request (500) instead of crashing
 * the whole process at import time regardless of NODE_ENV.
 */
export function requireAuth(
  options: { allowMember?: boolean } = {}
): (c: Context, next: Next) => Promise<Response | void> {
  return async (c: Context, next: Next) => {
    const secret = getConfig().jwtSecret

    if (!secret) {
      logger.error('JWT_SECRET missing in environment for protected route')
      return c.json({ message: 'Server misconfigured' }, StatusCodes.INTERNAL_SERVER_ERROR)
    }

    const jwtMiddleware = jwt({ secret, alg: 'HS256', verification: jwtVerification })
    return jwtMiddleware(c, async () => {
      // A member's token (self-service) is for /api/me only: every other
      // route refuses it here, before any group check, unless it opts in
      if (!options.allowMember && isMemberToken(c)) {
        throw new HTTPException(StatusCodes.FORBIDDEN, {
          message: 'Members can only use their own data',
        })
      }
      await next()
    })
  }
}

/** Role claim of the token issued to club members who aren't portal users */
export const MEMBER_ROLE = 'member'

/** Does the verified token belong to a plain member (self-service)? */
export function isMemberToken(c: Context): boolean {
  return (c.get('jwtPayload') as { role?: string } | undefined)?.role === MEMBER_ROLE
}

/** Member self-service is opt-in: MEMBER_SELF_SERVICE=true and a member group */
export function memberSelfServiceEnabled(): boolean {
  return getConfig().auth.memberSelfService && !!ldapConfig.memberDn
}

/** Is this LDAP uid currently in the member group? False while self-service is off. */
export async function isMember(uid: string): Promise<boolean> {
  return memberSelfServiceEnabled() ? isGroupMember(ldapConfig.memberDn, uid) : false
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

export async function isGroupMember(groupDn: string, uid: string): Promise<boolean> {
  return await withLdap(async (ldapClient) => {
    const { searchEntries: groupEntries } = await ldapClient.search(groupDn, {
      scope: 'base',
      filter: `(memberuid=${escapeLdapFilter(uid)})`,
      attributes: ['cn'],
    })

    return groupEntries.length > 0
  })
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
 * Require a current club member (LDAP member group) - or a portal user, who
 * may look at their own record too. Re-checked on every request like
 * requireFieldLeader, so removal from the group locks out at once. Answers
 * 404 while self-service is switched off.
 */
export function requireMember(): (c: Context, next: Next) => Promise<Response | void> {
  const authMiddleware = requireAuth({ allowMember: true })

  return async (c: Context, next: Next) => {
    if (!memberSelfServiceEnabled()) {
      return c.json({ message: 'Member self-service is not enabled' }, StatusCodes.NOT_FOUND)
    }

    return authMiddleware(c, async () => {
      try {
        const uid = getOperatorUid(c)
        if (!((await isMember(uid)) || (!isMemberToken(c) && (await isPortalUser(uid))))) {
          throw new HTTPException(StatusCodes.FORBIDDEN, {
            message: 'Only club members can perform this action',
          })
        }

        await next()
      } catch (err) {
        if (err instanceof HTTPException) throw err
        logger.error('Member check failed', { err: String(err) })
        throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
          message: 'Authorization check failed',
        })
      }
    })
  }
}

/** Is this uid in one of the INSTRUCTION_CONFIRMER_GROUPS? False when none is configured. */
export async function isInstructor(uid: string): Promise<boolean> {
  for (const dn of ldapConfig.instructionConfirmerGroups) {
    if (await isGroupMember(dn, uid)) return true
  }
  return false
}

/**
 * Require an instructor (INSTRUCTION_CONFIRMER_GROUPS) or the board, re-checked
 * per request. Member tokens are accepted: instructors need not be portal users.
 */
export function requireInstructor(): (c: Context, next: Next) => Promise<Response | void> {
  const authMiddleware = requireAuth({ allowMember: true })

  return async (c: Context, next: Next) => {
    return authMiddleware(c, async () => {
      try {
        const uid = getOperatorUid(c)
        if (!((await isBoardMember(uid)) || (await isInstructor(uid)))) {
          throw new HTTPException(StatusCodes.FORBIDDEN, {
            message: 'Only instructors and the board can perform this action',
          })
        }
        await next()
      } catch (err) {
        if (err instanceof HTTPException) throw err
        logger.error('Instructor check failed', { err: String(err) })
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

/** The uid claim of the verified session, undefined when there is none: for checks that must not fall back */
export function signedInUid(c: Context): string | undefined {
  const sub: unknown = (c.get('jwtPayload') as { sub?: unknown } | undefined)?.sub
  return typeof sub === 'string' && sub ? sub : undefined
}
