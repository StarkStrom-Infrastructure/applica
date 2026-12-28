// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
import { Hono } from 'hono'
import { db } from '../db'
import { requireFieldLeader } from '../middleware/auth'

export const app = new Hono().basePath('/courses')

// Protect all routes - requires authentication
app.use('/*', requireFieldLeader())

app.get('/', async (c) => {
  const dbResult = await db.query.courses.findMany()

  return c.json(dbResult)
})
