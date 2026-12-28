// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { asc, eq } from 'drizzle-orm'
import { db } from '../db'
import { members } from '../schema'
import { logger } from '../../common/logger'
import { useAuditLog } from '../../services/auditLog'
import {
  formatPhoneCleanupReport,
  runPhoneCleanup,
  type LdapMobileDirectory,
  type PhoneCleanupStore,
} from '../phoneCleanup'

/**
 * One-off cleanup of stored phone numbers, run by hand:
 *
 *   bun run db:normalise-phones              # dry run: counts only, writes nothing
 *   bun run db:normalise-phones --apply      # writes, in one transaction
 *   bun run db:normalise-phones --apply --skip-ldap
 *
 * Exit codes: 0 done, 1 failed (the transaction is rolled back), 2 wrong
 * arguments, 3 database done but the LDAP sync failed for some members.
 *
 * See docs/5-deployment.md#cleaning-up-phone-numbers.
 */

const OPERATOR = 'system:normalise-phones'
const USAGE = 'Usage: bun run db:normalise-phones [--dry-run | --apply] [--skip-ldap]'

const columns = {
  id: members.id,
  membershipNumber: members.membershipNumber,
  ldapUid: members.ldapUid,
  phoneMobile: members.phoneMobile,
  phoneLandline: members.phoneLandline,
  emergencyContactPhone: members.emergencyContactPhone,
}

const store: PhoneCleanupStore = {
  read: () => db.select(columns).from(members).orderBy(asc(members.id)),
  transaction: (fn) =>
    db.transaction(async (tx) => {
      const rows = await tx.select(columns).from(members).orderBy(asc(members.id)).for('update')
      return fn(rows, async (id, values) => {
        await tx
          .update(members)
          .set({ ...values, updatedAt: new Date() })
          .where(eq(members.id, id))
      })
    }),
}

/** Imported only when there is LDAP work, so a dry run never connects */
async function openLdap(): Promise<LdapMobileDirectory> {
  const { getLdapClient, safeUnbind } = await import('../../ldap')
  const ldapUserService = await import('../../services/ldapUserService')
  const client = await getLdapClient()
  return {
    getMobile: async (uid): Promise<{ mobile: string | null } | undefined> => {
      const user = await ldapUserService.getLdapUserByUid(client, uid)
      return user ? { mobile: user.mobile ?? null } : undefined
    },
    setMobile: async (uid, mobile): Promise<void> => {
      await ldapUserService.updateLdapUser(client, uid, { mobile })
    },
    close: () => safeUnbind(client),
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const unknown = args.filter((a) => !['--dry-run', '--apply', '--skip-ldap'].includes(a))
  if (unknown.length > 0 || (args.includes('--dry-run') && args.includes('--apply'))) {
    console.error(USAGE)
    process.exit(2)
  }
  const apply = args.includes('--apply')

  const audit = useAuditLog()
  try {
    const result = await runPhoneCleanup({
      apply,
      store,
      audit: {
        memberUpdated: (id, membershipNumber, fields) => audit.logMemberUpdated(id, membershipNumber, fields, OPERATOR),
        ldapUserUpdated: (uid, attributes) => audit.logLdapUserUpdated(uid, attributes, OPERATOR),
      },
      openLdap: args.includes('--skip-ldap') ? undefined : openLdap,
      warn: (message, meta) => logger.warn(message, meta),
    })
    console.log(formatPhoneCleanupReport(result))
    if (result.applied) {
      logger.info('Phone numbers normalised', {
        operator: OPERATOR,
        membersChecked: result.plan.membersChecked,
        membersChanged: result.plan.changes.length,
        membersStillInvalid: result.plan.membersStillInvalid,
        ldap: result.ldap,
      })
    }
    if (result.ldap && result.ldap.failed > 0) {
      // The database is done; a rerun finds nothing to change and won't retry
      // LDAP. The next edit of these members mirrors the number again.
      process.exit(3)
    }
  } catch (err) {
    // A failure inside the transaction rolls all of it back
    logger.error('Phone number normalisation failed', { err: String(err) })
    process.exit(1)
  }

  process.exit(0)
}

main()
