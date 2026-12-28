// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { accountLifecycleConfig, runAccountLifecycle, unlockAccount } from '../../services/accountLifecycle'
import { accountDeletionConfig, runAccountDeletion } from '../../services/accountDeletion'
import { flushAuditLog } from '../../services/auditLog'

/**
 * Account lifecycle by hand (services/accountLifecycle.ts).
 *
 *   bun run db:account-lifecycle report            counts only, writes nothing, whatever ACCOUNT_LIFECYCLE_MODE says
 *   bun run db:account-lifecycle run               as configured (off: nothing)
 *   bun run db:account-lifecycle rollback <uid>... group and authentik back for these accounts
 *   bun run db:account-lifecycle delete-report     deletion counts only, writes nothing, whatever ACCOUNT_DELETE_MODE says
 *   bun run db:account-lifecycle delete-list       accounts that qualify for deletion now, uid and end date; writes nothing
 *   bun run db:account-lifecycle delete-run        deletion as configured (off: nothing)
 */
const [cmd, ...uids] = process.argv.slice(2)
const config = accountLifecycleConfig()

if (cmd === 'report') {
  console.log(JSON.stringify(await runAccountLifecycle({ ...config, mode: 'report' })))
} else if (cmd === 'run') {
  console.log(JSON.stringify(await runAccountLifecycle(config)))
} else if (cmd === 'delete-report') {
  console.log(JSON.stringify(await runAccountDeletion({ ...accountDeletionConfig(), mode: 'report' })))
} else if (cmd === 'delete-list') {
  // Personal data, for the person at the terminal: check the links by hand before enforce
  await runAccountDeletion({ ...accountDeletionConfig(), mode: 'report' }, new Date(), (accounts) => {
    for (const a of accounts) console.log(`${a.uid}\t${a.endDate}`)
  })
} else if (cmd === 'delete-run') {
  console.log(JSON.stringify(await runAccountDeletion()))
} else if (cmd === 'rollback' && uids.length > 0) {
  for (const uid of uids) {
    try {
      await unlockAccount(uid, 'cli')
      console.log('unlocked 1')
    } catch {
      console.log('failed 1')
    }
  }
} else {
  console.error('usage: db:account-lifecycle report | run | rollback <uid>... | delete-report | delete-list | delete-run')
  process.exit(2)
}
await flushAuditLog()
process.exit(0)
