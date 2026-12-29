// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { ldapConfig } from '../ldap'
import { withLdap } from '../withLdap'
import { logger } from '../common/logger'
import { getConfig } from '../config'
import { OwnEntryError } from '../services/protectedAccounts'
import { setLdapUserPassword } from '../services/ldapPassword'
import { useAuditLog } from '../services/auditLog'
import { isMailboxAccount } from '../services/ldapMailbox'
import { assertLdapTargetAllowed, assertOperatorIsBoard } from '../services/ldapGuard'
import { requireFieldLeader, getOperatorUid, signedInUid, isFieldLeader, isBoardMember } from '../middleware/auth'
import { rateLimit } from '../middleware/rateLimit'
import {
  LdapUserFilterSchema,
  LdapUserUpdateSchema,
  LdapUserPasswordSchema,
  LdapUserBatchDeleteSchema,
  LdapUserBatchRemoveMemberGroupSchema,
} from '../models/ldapUser'
import {
  searchLdapUsers,
  getLdapUserByUid,
  updateLdapUser,
  deleteLdapUser,
  deleteLdapUsersBatch,
  getMembershipCandidates,
  getMembershipStatus,
  getMemberGroupUids,
  removeUidFromGroup,
  removeUidFromListGroups,
} from '../services/ldapUserService'

export const app = new Hono().basePath('/ldap/users')

app.use('*', requireFieldLeader())

// Rate limit modifications: 30 per min for PUT, 20 per min for DELETE
app.use('/batch/delete', rateLimit({ windowMs: 60_000, max: 20, methods: ['POST'] }))
app.use('/batch/remove-member-group', rateLimit({ windowMs: 60_000, max: 20, methods: ['POST'] }))
app.use(':uid', rateLimit({ windowMs: 60_000, max: 30, methods: ['PUT'] }))
app.use(':uid', rateLimit({ windowMs: 60_000, max: 20, methods: ['DELETE'] }))
// Guessing is not the point here, but a leaked token must not set passwords en masse: as tight as login
app.use(':uid/password', rateLimit({ windowMs: 60_000, max: getConfig().rateLimit.login, methods: ['PUT'] }))

/**
 * GET /ldap/users
 * List all LDAP users with optional filtering
 */
app.get('/', zValidator('query', LdapUserFilterSchema), async (c) => {
  try {
    return await withLdap(async (ldapClient) => {
      const filter = c.req.valid('query')

      const { membership, ...searchFilter } = filter
      const memberDn = ldapConfig.memberDn

      // The candidates need the whole directory: apply the filter before the limit
      let users = await searchLdapUsers(ldapClient, membership ? { ...searchFilter, limit: 10000 } : searchFilter)
      let memberGroupSize: number | undefined

      // Candidates only on request: group reads + one members query
      if (membership) {
        const groupUids = memberDn ? await getMemberGroupUids(ldapClient, memberDn) : new Set<string>()
        memberGroupSize = groupUids.size
        // An empty list reads like "nobody left": say when the group itself has no memberUid
        if (memberGroupSize === 0) logger.warn('LDAP member group has no memberUid (LDAP_MEMBER_GROUP_DN unset, wrong group, or no read ACL on memberUid)', { configured: memberDn !== '' })
        const candidates = memberDn ? await getMembershipCandidates(ldapClient, memberDn, undefined, groupUids) : new Map()
        users = users.flatMap((user) => {
          const candidate = candidates.get(user.uid.toLowerCase())
          return candidate?.status === membership
            ? [{ ...user, membership: candidate.status, membershipEndDate: candidate.endDate }]
            : []
        })
      }

      return c.json({
        users,
        count: users.length,
        ...(memberGroupSize === undefined ? {} : { memberGroupSize }),
      })
    })
  } catch (err) {
    logger.error('Failed to search LDAP users', {
      err: String(err),
    })
    throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
      message: 'Failed to search users',
    })
  }
})

/**
 * GET /ldap/users/:uid
 * Get a specific LDAP user by UID
 */
app.get('/:uid', async (c) => {
  try {
    return await withLdap(async (ldapClient) => {
      const uid = c.req.param('uid')

      const user = await getLdapUserByUid(ldapClient, uid)

      if (!user) {
        throw new HTTPException(StatusCodes.NOT_FOUND, {
          message: `User with uid ${uid} not found`,
        })
      }

      return c.json(user)
    })
  } catch (err) {
    if (err instanceof HTTPException) throw err

    logger.error('Failed to fetch LDAP user', {
      err: String(err),
    })
    throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
      message: 'Failed to fetch user',
    })
  }
})

/**
 * PUT /ldap/users/:uid
 * Update LDAP user attributes
 */
app.put('/:uid', zValidator('json', LdapUserUpdateSchema), async (c) => {
  try {
    return await withLdap(async (ldapClient) => {
      const uid = c.req.param('uid')
      const { confirmMailboxMail, ...update } = c.req.valid('json')
      const operatorUid = getOperatorUid(c)

      // Leader and board accounts are off limits; a new mail address (it takes
      // the account over via password recovery) is a board decision
      const target = await assertLdapTargetAllowed(ldapClient, uid, operatorUid)
      if (update.mail.trim().toLowerCase() !== target.mail.trim().toLowerCase()) {
        await assertOperatorIsBoard(operatorUid)
      }

      // Switching a mailbox on or off hands out or takes away mail of the club
      if (update.mailEnabled !== undefined && update.mailEnabled !== (target.mailEnabled === true)) {
        await assertOperatorIsBoard(operatorUid)
      }

      // A mailbox account's mail is its mail server login: change it only on purpose
      if (
        !confirmMailboxMail &&
        update.mail.trim().toLowerCase() !== target.mail.trim().toLowerCase() &&
        isMailboxAccount(target, getConfig().org.mailDomain)
      ) {
        throw new HTTPException(StatusCodes.CONFLICT, {
          message: `User ${uid} has a mailbox: changing the mail needs confirmMailboxMail`,
        })
      }

      const updatedUser = await updateLdapUser(ldapClient, uid, update, { signedInAs: signedInUid(c) })

      logger.info('LDAP user updated', {
        uid,
      })

      // Log LDAP user update for audit trail
      const { logLdapUserUpdated } = useAuditLog()
      logLdapUserUpdated(uid, Object.keys(update), operatorUid)

      return c.json(updatedUser)
    })
  } catch (err) {
    if (err instanceof OwnEntryError) return c.json({ message: err.message, refused: err.refused }, err.status)
    if (err instanceof HTTPException) throw err

    const message = err instanceof Error ? err.message : String(err)

    if (message.includes('not found')) {
      throw new HTTPException(StatusCodes.NOT_FOUND, {
        message,
      })
    }

    logger.error('Failed to update LDAP user', {
      err: message,
    })
    throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
      message: 'Failed to update user',
    })
  }
})

/**
 * PUT /ldap/users/:uid/password
 * Set the password of a normal user (through authentik when configured, see
 * ldapPassword.ts). The password is never logged or returned.
 */
app.put('/:uid/password', zValidator('json', LdapUserPasswordSchema), async (c) => {
  try {
    return await withLdap(async (ldapClient) => {
      const uid = c.req.param('uid')
      const { password } = c.req.valid('json')
      const operatorUid = getOperatorUid(c)

      // Whoever sets a password can sign in as that person, in every service
      await assertOperatorIsBoard(operatorUid)
      // Same restrictions as editing, and on top: nobody (board included) sets
      // the password of a leader or board account
      const target = await assertLdapTargetAllowed(ldapClient, uid, operatorUid)
      if ((await isFieldLeader(target.uid)) || (await isBoardMember(target.uid))) {
        throw new HTTPException(StatusCodes.FORBIDDEN, { message: 'Passwords of leader and board accounts cannot be set here' })
      }
      const via = await setLdapUserPassword(ldapClient, target, password)

      logger.info('LDAP user password set', { uid, via })
      const { logPasswordChanged } = useAuditLog()
      logPasswordChanged(uid, operatorUid)

      return c.json({ message: `Password of ${uid} set`, via })
    })
  } catch (err) {
    if (err instanceof HTTPException) throw err

    logger.error('Failed to set LDAP user password', {
      err: err instanceof Error ? err.message : String(err),
    })
    throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
      message: 'Failed to set password',
    })
  }
})

/**
 * DELETE /ldap/users/:uid
 * Delete a single LDAP user
 */
app.delete('/:uid', async (c) => {
  try {
    return await withLdap(async (ldapClient) => {
      const uid = c.req.param('uid')
      const operatorUid = getOperatorUid(c)

      await assertLdapTargetAllowed(ldapClient, uid, operatorUid, { boardOnly: true })
      await deleteLdapUser(ldapClient, uid)

      logger.info('LDAP user deleted', {
        uid,
      })

      // Log LDAP user deletion for audit trail
      const { logLdapUserDeleted } = useAuditLog()
      logLdapUserDeleted(uid, operatorUid)

      return c.json({
        message: `User ${uid} deleted successfully`,
      })
    })
  } catch (err) {
    if (err instanceof HTTPException) throw err

    const message = err instanceof Error ? err.message : String(err)

    if (message.includes('not found')) {
      throw new HTTPException(StatusCodes.NOT_FOUND, {
        message,
      })
    }

    logger.error('Failed to delete LDAP user', {
      err: message,
    })
    throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
      message: 'Failed to delete user',
    })
  }
})

/**
 * POST /ldap/users/batch/delete
 * Delete multiple LDAP users with detailed error reporting
 */
app.post('/batch/delete', zValidator('json', LdapUserBatchDeleteSchema), async (c) => {
  try {
    return await withLdap(async (ldapClient) => {
      const { uids } = c.req.valid('json')
      const operatorUid = getOperatorUid(c)

      // Board only; every uid must be a person in the people tree
      await assertOperatorIsBoard(operatorUid)
      for (const uid of uids) {
        try {
          await assertLdapTargetAllowed(ldapClient, uid, operatorUid, { boardOnly: true })
        } catch (err) {
          // Unknown uids are reported per uid by the batch itself
          if (!(err instanceof HTTPException && err.status === StatusCodes.NOT_FOUND)) throw err
        }
      }

      const result = await deleteLdapUsersBatch(ldapClient, uids)

      // Return 207 Multi-Status if there were some failures
      const statusCode = result.failed.length > 0 ? 207 : 200

      logger.info('LDAP users batch deletion completed', {
        total: uids.length,
        successful: result.successful.length,
        failed: result.failed.length,
      })

      // Log each successfully deleted user for audit trail
      const { logLdapUserDeleted } = useAuditLog()
      result.successful.forEach(uid => {
        logLdapUserDeleted(uid, operatorUid)
      })

      return c.json(
        {
          message: `${result.successful.length}/${uids.length} users deleted successfully`,
          deletedCount: result.successful.length,
          successful: result.successful,
          failed: result.failed,
        },
        statusCode as any
      )
    })
  } catch (err) {
    if (err instanceof HTTPException) throw err

    const message = err instanceof Error ? err.message : String(err)

    logger.error('Failed to batch delete LDAP users', {
      err: message,
    })
    throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
      message: 'Failed to delete users',
    })
  }
})

/**
 * POST /ldap/users/batch/remove-member-group
 * Remove uids from the member group (LDAP_MEMBER_GROUP_DN, nothing else).
 * Board only; each uid must still be exited or orphaned, otherwise it is refused.
 */
app.post('/batch/remove-member-group', zValidator('json', LdapUserBatchRemoveMemberGroupSchema), async (c) => {
  try {
    return await withLdap(async (ldapClient) => {
      const { uids } = c.req.valid('json')
      const operatorUid = getOperatorUid(c)

      await assertOperatorIsBoard(operatorUid)

      const memberDn = ldapConfig.memberDn
      if (!memberDn) {
        throw new HTTPException(StatusCodes.CONFLICT, { message: 'LDAP_MEMBER_GROUP_DN is not configured' })
      }

      // Re-check on the server: the list in the browser may be stale
      const inGroup = await getMemberGroupUids(ldapClient, memberDn)
      const byLower = new Map([...inGroup].map((u) => [u.toLowerCase(), u]))
      const candidates = await getMembershipCandidates(ldapClient, memberDn, new Date(), inGroup)

      const successful: string[] = []
      const alreadyRemoved: string[] = []
      const failed: Array<{ uid: string; error: string }> = []
      let listGroupFailures = 0
      const { logLdapUserMemberGroupRemoved } = useAuditLog()

      const seen = new Set<string>()
      for (const uid of uids) {
        const key = uid.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)

        const stored = byLower.get(key)
        if (!stored) {
          // Not in the group (any more): nothing to do, not counted as removed
          alreadyRemoved.push(uid)
          continue
        }
        const candidate = candidates.get(key)
        if (!candidate) {
          failed.push({ uid, error: 'Not a candidate: active member, board, field leader or kept account' })
          continue
        }
        try {
          // An orphan has to be a person in the people tree
          if (candidate.status === 'orphan') {
            await assertLdapTargetAllowed(ldapClient, stored, operatorUid, { boardOnly: true })
          }
          // Member row just before the write (race with a member update)
          if (!(await getMembershipStatus(ldapClient, stored))) {
            failed.push({ uid, error: 'Not a candidate: membership changed meanwhile' })
            continue
          }
          await removeUidFromGroup(ldapClient, memberDn, stored)
          successful.push(uid)
          // Groups that follow the member group: a failure there does not undo the removal
          const lists = await removeUidFromListGroups(ldapClient, stored)
          if (lists.failed > 0) listGroupFailures++
          logLdapUserMemberGroupRemoved(stored, operatorUid)
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err)
          logger.warn('Failed to remove uid from member group', { uid, err: error })
          failed.push({ uid, error })
        }
      }

      logger.info('LDAP member group removal completed', {
        total: uids.length,
        successful: successful.length,
        failed: failed.length,
        listGroupFailures,
      })

      return c.json(
        {
          message: `${successful.length}/${uids.length} users removed from the member group`,
          listGroupFailures,
          removedCount: successful.length,
          successful,
          alreadyRemoved,
          failed,
        },
        (failed.length > 0 ? 207 : 200) as any
      )
    })
  } catch (err) {
    if (err instanceof HTTPException) throw err

    logger.error('Failed to remove users from member group', {
      err: err instanceof Error ? err.message : String(err),
    })
    throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
      message: 'Failed to remove users from member group',
    })
  }
})
