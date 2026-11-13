import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { getLdapClient, safeUnbind } from '../ldap'
import { logger } from '../common/logger'
import { useAuditLog } from '../services/auditLog'
import { assertLdapTargetAllowed, assertOperatorIsBoard } from '../services/ldapGuard'
import { requireFieldLeader, getOperatorUid } from '../middleware/auth'
import { rateLimit } from '../middleware/rateLimit'
import {
  LdapUserFilterSchema,
  LdapUserUpdateSchema,
  LdapUserBatchDeleteSchema,
} from '../models/ldapUser'
import {
  searchLdapUsers,
  getLdapUserByUid,
  updateLdapUser,
  deleteLdapUser,
  deleteLdapUsersBatch,
} from '../services/ldapUserService'

export const app = new Hono().basePath('/ldap/users')

app.use('*', requireFieldLeader())

// Rate limit modifications: 30 per min for PUT, 20 per min for DELETE
app.use('/batch/delete', rateLimit({ windowMs: 60_000, max: 20, methods: ['POST'] }))
app.use(':uid', rateLimit({ windowMs: 60_000, max: 30, methods: ['PUT'] }))
app.use(':uid', rateLimit({ windowMs: 60_000, max: 20, methods: ['DELETE'] }))

/**
 * GET /ldap/users
 * List all LDAP users with optional filtering
 */
app.get('/', zValidator('query', LdapUserFilterSchema), async (c) => {
  let ldapClient
  try {
    ldapClient = await getLdapClient()
    const filter = c.req.valid('query')

    const users = await searchLdapUsers(ldapClient, filter)

    return c.json({
      users,
      count: users.length,
    })
  } catch (err) {
    logger.error('Failed to search LDAP users', {
      err: String(err),
    })
    throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
      message: 'Failed to search users',
    })
  } finally {
    await safeUnbind(ldapClient)
  }
})

/**
 * GET /ldap/users/:uid
 * Get a specific LDAP user by UID
 */
app.get('/:uid', async (c) => {
  let ldapClient
  try {
    ldapClient = await getLdapClient()
    const uid = c.req.param('uid')

    const user = await getLdapUserByUid(ldapClient, uid)

    if (!user) {
      throw new HTTPException(StatusCodes.NOT_FOUND, {
        message: `User with uid ${uid} not found`,
      })
    }

    return c.json(user)
  } catch (err) {
    if (err instanceof HTTPException) throw err

    logger.error('Failed to fetch LDAP user', {
      err: String(err),
    })
    throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
      message: 'Failed to fetch user',
    })
  } finally {
    await safeUnbind(ldapClient)
  }
})

/**
 * PUT /ldap/users/:uid
 * Update LDAP user attributes
 */
app.put('/:uid', zValidator('json', LdapUserUpdateSchema), async (c) => {
  let ldapClient
  try {
    ldapClient = await getLdapClient()
    const uid = c.req.param('uid')
    const update = c.req.valid('json')
    const operatorUid = getOperatorUid(c)

    // Leader and board accounts are off limits; a new mail address (it takes
    // the account over via password recovery) is a board decision
    const target = await assertLdapTargetAllowed(ldapClient, uid, operatorUid)
    if (update.mail.trim().toLowerCase() !== target.mail.trim().toLowerCase()) {
      await assertOperatorIsBoard(operatorUid)
    }

    const updatedUser = await updateLdapUser(ldapClient, uid, update)

    logger.info('LDAP user updated', {
      uid,
    })

    // Log LDAP user update for audit trail
    const { logLdapUserUpdated } = useAuditLog()
    logLdapUserUpdated(uid, Object.keys(update), operatorUid)

    return c.json(updatedUser)
  } catch (err) {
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
  } finally {
    await safeUnbind(ldapClient)
  }
})

/**
 * DELETE /ldap/users/:uid
 * Delete a single LDAP user
 */
app.delete('/:uid', async (c) => {
  let ldapClient
  try {
    ldapClient = await getLdapClient()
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
  } finally {
    await safeUnbind(ldapClient)
  }
})

/**
 * POST /ldap/users/batch/delete
 * Delete multiple LDAP users with detailed error reporting
 */
app.post('/batch/delete', zValidator('json', LdapUserBatchDeleteSchema), async (c) => {
  let ldapClient
  try {
    ldapClient = await getLdapClient()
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
  } catch (err) {
    if (err instanceof HTTPException) throw err

    const message = err instanceof Error ? err.message : String(err)

    logger.error('Failed to batch delete LDAP users', {
      err: message,
    })
    throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, {
      message: 'Failed to delete users',
    })
  } finally {
    await safeUnbind(ldapClient)
  }
})
