// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { StatusCodes } from 'http-status-codes'
import { logger } from '../common/logger'
import { getOperatorUid, requireBoard } from '../middleware/auth'
import { rateLimit } from '../middleware/rateLimit'
import { useAuditLog } from '../services/auditLog'
import { getSlackReport, refreshSlack, slackEnabled, slackStatus } from '../services/slackReport'

export const app = new Hono().basePath('/slack')

// Without SLACK_BOT_TOKEN the feature does not exist; the board check comes first
app.use('*', requireBoard())
app.use('*', async (_c, next) => {
  if (!slackEnabled()) throw new HTTPException(StatusCodes.CONFLICT, { message: 'Slack is not configured' })
  await next()
})
app.use('/refresh', rateLimit({ windowMs: 60_000, max: 6, methods: ['POST'] }))

app.use('*', async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})

/** GET /slack/report - the last fetched comparison (null until the first fetch) and the state of the fetching */
app.get('/report', async (c) => c.json({ status: slackStatus(), report: await getSlackReport() }))

/**
 * POST /slack/refresh - starts a fetch in the background (202); the page polls GET /slack/report.
 * A run that is already going is joined.
 */
app.post('/refresh', (c) => {
  refreshSlack(1).catch((err: unknown) => logger.error('Slack refresh failed', { err: err instanceof Error ? err.message : 'unexpected error' }))
  useAuditLog().logSlackRefreshed(getOperatorUid(c))
  return c.json({ status: slackStatus() }, StatusCodes.ACCEPTED)
})
