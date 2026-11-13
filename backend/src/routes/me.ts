import { Hono } from 'hono'
import { StatusCodes } from 'http-status-codes'
import { getOperatorUid, requireMember } from '../middleware/auth'
import { getOwnMember } from '../services/memberService'

export const app = new Hono().basePath('/me')

// Club members (and portal users) see only their own record. Mounted before
// the field-leader routes in index.ts; requireMember re-checks the LDAP
// member group on every request.
app.use('*', requireMember())

/**
 * GET /me - the caller's own record, found only by members.ldapUid == the
 * token's uid (never by e-mail). Read-only.
 */
app.get('/', async (c) => {
  const member = await getOwnMember(getOperatorUid(c))
  if (member === 'ambiguous') {
    return c.json(
      {
        code: 'member_ambiguous',
        message: 'Your account matches more than one membership record. Please contact the board.',
      },
      StatusCodes.CONFLICT
    )
  }
  if (member === 'mismatch') {
    return c.json(
      {
        code: 'member_link_changed',
        message: 'The login account behind your membership record has changed. Please contact the board.',
      },
      StatusCodes.CONFLICT
    )
  }
  if (!member) {
    return c.json(
      {
        code: 'member_not_linked',
        message: 'No membership record is linked to this account. Please ask the board to link it.',
      },
      StatusCodes.NOT_FOUND
    )
  }
  return c.json(member, StatusCodes.OK)
})
