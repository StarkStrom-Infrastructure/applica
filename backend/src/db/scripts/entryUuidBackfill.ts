// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { backfillEntryUuids } from '../../services/entryUuidBackfill'

/**
 * Store the entryUUID for members linked before that column existed (services/entryUuidBackfill.ts).
 * Prints counts only.
 *
 *   bun run db:entry-uuid-backfill report   writes nothing
 *   bun run db:entry-uuid-backfill run
 */
const cmd = process.argv[2]
if (cmd !== 'report' && cmd !== 'run') {
  console.error('usage: db:entry-uuid-backfill report | run')
  process.exit(2)
}
console.log(JSON.stringify(await backfillEntryUuids(cmd === 'run')))
process.exit(0)
