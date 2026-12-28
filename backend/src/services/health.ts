// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import { db } from '../db/db'
import { withLdap } from '../withLdap'
import { logger } from '../common/logger'
import { checkLegalTexts } from './legalTexts'
import { getJobStatus, isStale, type JobName } from './jobStatus'

/**
 * Readiness of the backend for /api/ready. The response carries booleans and
 * timestamps only; the reason of a failure goes to the log, never to the caller
 * (the endpoint is public).
 */

export type ReadyStatus = 'ok' | 'degraded' | 'down'
export type JobReport = { lastRunAt: string | null; lastOkAt: string | null; lastError: boolean }
export type ReadyReport = {
  status: ReadyStatus
  checks: {
    db: { ok: boolean }
    migrations: { ok: boolean }
    ldap: { ok: boolean }
    jobs: { ok: boolean; retention?: JobReport; authentik?: JobReport; slack?: JobReport }
    legalTexts: { ok: boolean }
  }
}

const CHECK_TIMEOUT_MS = 2000
const CACHE_MS = 5000
const JOURNAL = join(import.meta.dir, '../db/migrations/meta/_journal.json')

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function check(name: string, fn: () => Promise<boolean>): Promise<boolean> {
  try {
    return await withTimeout(fn(), CHECK_TIMEOUT_MS)
  } catch (err) {
    logger.warn('Readiness check failed', { check: name, err: String(err) })
    return false
  }
}

function journalCount(): number {
  const journal = JSON.parse(readFileSync(JOURNAL, 'utf8')) as { entries: unknown[] }
  return journal.entries.length
}

/** Every migration of the journal has a row in drizzle's bookkeeping table */
async function migrationsApplied(): Promise<boolean> {
  const rows = (await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`)) as unknown as { n: number }[]
  const applied = Number(rows[0]?.n ?? 0)
  const expected = journalCount()
  if (applied < expected) logger.warn('Database migrations are behind', { applied, expected })
  return applied >= expected
}

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString())

function jobReport(name: JobName): JobReport | undefined {
  const job = getJobStatus(name)
  if (!job) return undefined
  return { lastRunAt: iso(job.lastRunAt), lastOkAt: iso(job.lastOkAt), lastError: job.lastError }
}

export async function computeReady(): Promise<ReadyReport> {
  const dbOk = await check('db', async () => {
    await db.execute(sql`select 1`)
    return true
  })
  // Without a database there is nothing to compare
  const migrationsOk = dbOk && (await check('migrations', migrationsApplied))
  const ldapOk = await check('ldap', () => withLdap(async () => true))

  // Applications whose accepted wording is not installed: degraded, the form itself works
  const legalTextsOk = dbOk && (await check('legalTexts', async () => (await checkLegalTexts()).length === 0))

  const retention = jobReport('retention')
  const authentik = jobReport('authentik')
  const slack = jobReport('slack')
  const jobsOk = !isStale('retention')
  if (!jobsOk) logger.warn('Retention job has not succeeded within twice its interval')

  const status: ReadyStatus = !dbOk || !migrationsOk ? 'down' : ldapOk && jobsOk && (legalTextsOk || !dbOk) ? 'ok' : 'degraded'
  return {
    status,
    checks: {
      db: { ok: dbOk },
      migrations: { ok: migrationsOk },
      ldap: { ok: ldapOk },
      legalTexts: { ok: legalTextsOk || !dbOk },
      jobs: { ok: jobsOk, ...(retention && { retention }), ...(authentik && { authentik }), ...(slack && { slack }) },
    },
  }
}

let cached: { at: number; report: Promise<ReadyReport> } | null = null

/** Cached for a few seconds (also while running), so polling cannot hammer the database or the directory */
export function getReady(now = Date.now()): Promise<ReadyReport> {
  if (!cached || now - cached.at >= CACHE_MS) {
    cached = { at: now, report: computeReady() }
  }
  return cached.report
}

/** Tests only */
export function resetReadyCache(): void {
  cached = null
}
