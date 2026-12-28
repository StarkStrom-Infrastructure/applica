// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * In-memory run record of the background jobs, reported by /api/ready.
 * Lost on restart on purpose: the job runs once at startup anyway.
 */
export type JobName = 'retention' | 'authentik' | 'slack'

export type JobStatus = {
  registeredAt: number
  intervalMs: number
  lastRunAt: number | null
  lastOkAt: number | null
  lastError: boolean
}

const jobs = new Map<JobName, JobStatus>()

export function registerJob(name: JobName, intervalMs: number, now = Date.now()): void {
  jobs.set(name, { registeredAt: now, intervalMs, lastRunAt: null, lastOkAt: null, lastError: false })
}

export function recordRun(name: JobName, ok: boolean, now = Date.now()): void {
  const job = jobs.get(name)
  if (!job) return
  job.lastRunAt = now
  job.lastError = !ok
  if (ok) job.lastOkAt = now
}

export function getJobStatus(name: JobName): Readonly<JobStatus> | undefined {
  return jobs.get(name)
}

/** The job never succeeded (or not again) within twice its interval since it started */
export function isStale(name: JobName, now = Date.now()): boolean {
  const job = jobs.get(name)
  if (!job) return false
  return now - (job.lastOkAt ?? job.registeredAt) > 2 * job.intervalMs
}

/** Tests only */
export function resetJobStatus(): void {
  jobs.clear()
}
