import { db } from './index'
import { members } from './schema'
import { eq, inArray } from 'drizzle-orm'
import { logger } from '../common/logger'

/**
 * Delete the member record linked to an LDAP user (by ldap uid, never by mail:
 * a mail can belong to a different member). Called when an LDAP user is
 * deleted to maintain consistency. An empty uid deletes nothing.
 */
export async function deleteUserFromDatabase(uid: string | null | undefined): Promise<void> {
  if (!uid) {
    logger.warn('Skipped member cleanup: LDAP uid missing')
    return
  }
  try {
    const deletedMembers = await db.delete(members).where(eq(members.ldapUid, uid)).returning()

    logger.info('User records deleted from database', {
      uid,
      membersDeleted: deletedMembers.length,
    })
  } catch (err) {
    logger.error('Failed to delete user records from database', {
      uid,
      err: String(err),
    })
    // Don't re-throw - we still want to complete the LDAP delete
    // but log the error
  }
}

/**
 * Delete the member records linked to several LDAP users (by ldap uid)
 */
export async function deleteUsersFromDatabase(uids: string[]): Promise<{
  membersDeleted: number
}> {
  const valid = uids.filter((u) => !!u)
  if (valid.length === 0) return { membersDeleted: 0 }

  try {
    const deletedMembers = await db.delete(members).where(inArray(members.ldapUid, valid)).returning()

    logger.info('User records batch deleted from database', {
      uidsProcessed: valid.length,
      membersDeleted: deletedMembers.length,
    })

    return { membersDeleted: deletedMembers.length }
  } catch (err) {
    logger.error('Failed to batch delete user records from database', {
      uidsCount: valid.length,
      err: String(err),
    })
    return { membersDeleted: 0 }
  }
}
