import { db } from './index'
import { members } from './schema'
import { eq } from 'drizzle-orm'
import { logger } from '../common/logger'

/**
 * Delete all database records associated with a user (by university email)
 * Called when an LDAP user is deleted to maintain consistency
 */
export async function deleteUserFromDatabase(email: string): Promise<void> {
  try {
    // Delete member record for this email (search by university email)
    const deletedMembers = await db
      .delete(members)
      .where(eq(members.emailUniversity, email))
      .returning()

    logger.info('User records deleted from database', {
      email,
      membersDeleted: deletedMembers.length,
    })
  } catch (err) {
    logger.error('Failed to delete user records from database', {
      email,
      err: String(err),
    })
    // Don't re-throw - we still want to complete the LDAP delete
    // but log the error
  }
}

/**
 * Delete all database records for multiple users (by university email)
 */
export async function deleteUsersFromDatabase(emails: string[]): Promise<{
  membersDeleted: number
}> {
  let totalMembersDeleted = 0

  try {
    for (const email of emails) {
      const deletedMembers = await db
        .delete(members)
        .where(eq(members.emailUniversity, email))
        .returning()

      totalMembersDeleted += deletedMembers.length
    }

    logger.info('User records batch deleted from database', {
      emailsProcessed: emails.length,
      membersDeleted: totalMembersDeleted,
    })

    return {
      membersDeleted: totalMembersDeleted,
    }
  } catch (err) {
    logger.error('Failed to batch delete user records from database', {
      emailsCount: emails.length,
      err: String(err),
    })
    // Return partial results
    return {
      membersDeleted: totalMembersDeleted,
    }
  }
}
