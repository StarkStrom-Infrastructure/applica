// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { Hono } from 'hono'
import { getReady } from '../services/health'

export const app = new Hono()

// Liveness: the process answers; deliberately touches neither database nor LDAP
app.get('/health', (c) => c.json({ status: 'ok' }))

// Readiness: 503 only when the backend cannot work at all (database, migrations).
// A directory outage is "degraded" with 200: the public application form still works.
app.get('/ready', async (c) => {
  const report = await getReady()
  c.header('Cache-Control', 'no-store')
  return c.json(report, report.status === 'down' ? 503 : 200)
})
