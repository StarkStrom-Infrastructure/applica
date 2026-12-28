// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { StatusCodes } from 'http-status-codes'
import { requireBoard } from '../middleware/auth'
import { AUDIT_ACTIONS, listAuditLog } from '../services/auditLog'

export const app = new Hono()

const AuditLogQuery = z.object({
  action: z.enum(AUDIT_ACTIONS).optional(),
  from: z.coerce.date().optional(),
  // A plain date means the whole day: up to the start of the next one
  to: z
    .string()
    .transform((v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(Date.parse(v) + 86_400_000) : new Date(v)))
    .refine((d) => !Number.isNaN(d.getTime()), 'Invalid date')
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
})

/**
 * GET /audit-log - the persisted audit trail, board only, newest first.
 * Reading it is deliberately not audited itself.
 */
app.get('/audit-log', requireBoard(), zValidator('query', AuditLogQuery), async (c) => {
  const { items, total } = await listAuditLog(c.req.valid('query'))
  return c.json({ total, items }, StatusCodes.OK)
})
