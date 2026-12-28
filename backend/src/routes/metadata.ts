// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { Hono } from 'hono'
import { db } from '../db'
import { requireFieldLeader } from '../middleware/auth'
import { logger } from '../common/logger'

export const app = new Hono()

app.use('/*', requireFieldLeader())

/**
 * GET /courses-and-fields - Get both courses and fields
 */
app.get('/courses-and-fields', async (c) => {
  try {
    const [courses, fields] = await Promise.all([
      db.query.courses.findMany(),
      db.query.fields.findMany(),
    ])

    return c.json({ courses, fields })
  } catch (err) {
    logger.error('Failed to fetch courses and fields', { err: String(err) })
    return c.json({ error: 'Failed to fetch courses and fields' }, 500)
  }
})
