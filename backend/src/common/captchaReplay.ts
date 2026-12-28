// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from 'node:crypto'
import { lt } from 'drizzle-orm'
import { db } from '../db/index'
import { captchaUsedChallenges } from '../db/schema'

/**
 * Altcha solutions are stateless: signed and expiring, but valid any number
 * of times until then. This remembers a hash of each accepted challenge
 * signature until it has expired, so one solved challenge buys one
 * submission. A table rather than memory: it survives restarts and keeps
 * working if the backend is ever run twice.
 */

function hashOf(signature: string): string {
  return createHash('sha256').update(signature).digest('hex')
}

/** True the first time a challenge is presented, false for every reuse */
export async function consumeChallenge(signature: string, expiresAt: Date): Promise<boolean> {
  const inserted = await db
    .insert(captchaUsedChallenges)
    .values({ hash: hashOf(signature), expiresAt })
    .onConflictDoNothing()
    .returning({ hash: captchaUsedChallenges.hash })

  return inserted.length > 0
}

export async function deleteExpiredChallenges(now = new Date()): Promise<number> {
  const deleted = await db
    .delete(captchaUsedChallenges)
    .where(lt(captchaUsedChallenges.expiresAt, now))
    .returning({ hash: captchaUsedChallenges.hash })

  return deleted.length
}
