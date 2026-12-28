// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import type { Context, Next } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { withLdap } from '../withLdap'
import { logger } from '../common/logger'
import { requireFieldLeader, signedInUid } from '../middleware/auth'
import { rateLimit } from '../middleware/rateLimit'
import { GroupMemberAddSchema } from '../models/group'
import { useAuditLog } from '../services/auditLog'
import {
  addGroupMember,
  groupManagementEnabled,
  listGroupMembers,
  listManageableGroups,
  removeGroupMember,
  requireManagedGroup,
} from '../services/groupManagement'

/**
 * /groups - group members of the allow-list LDAP_MANAGED_GROUPS. Portal users
 * only, then checked per group. Off while the list is empty. The session is a
 * bearer token, never a cookie, so another site cannot make a browser write here
 */
export const app = new Hono()

// First, so that it also sees what the session check below refuses
app.use('/groups/*', auditRefusals)
app.use('/groups/*', requireFieldLeader())
const writeLimit = rateLimit({ windowMs: 60_000, max: 30, methods: ['POST', 'DELETE'] })
app.use('/groups/:name/*', writeLimit)

const PATH = /\/groups(?:\/([^/]+)\/members(?:\/([^/]+))?)?\/?$/

const decoded = (part: string | undefined): string | undefined => {
  if (part === undefined) return undefined
  try {
    return decodeURIComponent(part).slice(0, 64)
  } catch {
    return part.slice(0, 64)
  }
}

/** Every refusal and every change that failed goes to the audit log, whichever check said no */
async function auditRefusals(c: Context, next: Next): Promise<void> {
  await next()
  const status = c.res.status
  const writing = c.req.method === 'POST' || c.req.method === 'DELETE'
  // 401: nobody to name; 429: the rate limit logs itself
  if (status < 400 || status === 401 || status === 429 || (!writing && status !== 403)) return
  const operatorUid = signedInUid(c)
  if (!operatorUid) return
  const [, group, pathUid] = PATH.exec(c.req.path) ?? []
  let ldapUid = decoded(pathUid)
  if (c.req.method === 'POST') {
    const body: unknown = await c.req.json().catch(() => undefined)
    const asked = (body as { uid?: unknown } | undefined)?.uid
    if (typeof asked === 'string') ldapUid = asked.slice(0, 64)
  }
  useAuditLog().logLdapGroupRefused(operatorUid, {
    change: !writing ? 'read' : c.req.method === 'POST' ? 'add' : 'remove',
    group: decoded(group),
    ldapUid,
    status,
    reason: c.error?.message ?? 'Invalid request',
  })
}

/** The verified uid; no fallback to 'system' on this path */
function operator(c: Context): string {
  const uid = signedInUid(c)
  if (!uid) throw new HTTPException(StatusCodes.UNAUTHORIZED, { message: 'Authentication required' })
  return uid
}

function assertEnabled(): void {
  if (!groupManagementEnabled()) throw new HTTPException(StatusCodes.NOT_FOUND, { message: 'Group management is not enabled' })
}

/** Refusals pass through; anything else is logged and answered without details */
async function answer<T>(what: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (err) {
    if (err instanceof HTTPException) throw err
    const name = err instanceof Error ? err.name : 'Error'
    logger.error(`Failed to ${what}`, { err: err instanceof Error ? err.message : String(err) })
    if (name === 'InsufficientAccessError') {
      throw new HTTPException(StatusCodes.BAD_GATEWAY, { message: 'The directory refused the change: Applica may not write this group' })
    }
    if (name === 'NoSuchObjectError') {
      throw new HTTPException(StatusCodes.BAD_GATEWAY, { message: 'This group does not exist in the directory' })
    }
    throw new HTTPException(StatusCodes.INTERNAL_SERVER_ERROR, { message: `Failed to ${what}` })
  }
}

/** The groups the signed-in user may manage; the answer also drives the navigation */
app.get('/groups', async (c) => {
  if (!groupManagementEnabled()) return c.json({ enabled: false, groups: [] })
  const groups = await answer('list groups', () => listManageableGroups(operator(c)))
  return c.json({ enabled: true, groups: groups.map((g) => ({ name: g.name })) })
})

app.get('/groups/:name/members', async (c) => {
  assertEnabled()
  return answer('list group members', async () => {
    const group = await requireManagedGroup(operator(c), c.req.param('name'))
    const members = await withLdap((client) => listGroupMembers(client, group))
    return c.json({ name: group.name, members })
  })
})

app.post('/groups/:name/members', zValidator('json', GroupMemberAddSchema), async (c) => {
  assertEnabled()
  return answer('add the group member', async () => {
    const uid = operator(c)
    const group = await requireManagedGroup(uid, c.req.param('name'))
    const changed = await withLdap((client) => addGroupMember(client, group, c.req.valid('json').uid, uid))
    return c.json({ changed })
  })
})

app.delete('/groups/:name/members/:uid', async (c) => {
  assertEnabled()
  return answer('remove the group member', async () => {
    const uid = operator(c)
    const group = await requireManagedGroup(uid, c.req.param('name'))
    const changed = await withLdap((client) => removeGroupMember(client, group, c.req.param('uid'), uid))
    return c.json({ changed })
  })
})
