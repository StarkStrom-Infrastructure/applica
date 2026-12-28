// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { StatusCodes } from 'http-status-codes'
import { getOperatorUid, requireBoard } from '../middleware/auth'
import { SepaItemReturn, SepaRunCreate, SepaRunUpdate } from '../models/sepa'
import * as sepaRuns from '../services/sepaRuns'
import * as sepaReturns from '../services/sepaReturns'

export const app = new Hono()

const Ids = zValidator('param', z.object({ id: z.coerce.number().int().positive(), itemId: z.coerce.number().int().positive().optional() }))

// The treasurer's tool: board only
app.use('/sepa/*', requireBoard())

/** GET /sepa/settings - what the page needs to prefill the create form */
app.get('/sepa/settings', (c) => c.json(sepaRuns.sepaSettings()))

app.get('/sepa/runs', async (c) => c.json(await sepaRuns.listRuns()))

app.post('/sepa/runs', zValidator('json', SepaRunCreate), async (c) =>
  c.json(await sepaRuns.createRun(c.req.valid('json'), getOperatorUid(c)), StatusCodes.CREATED)
)

app.get('/sepa/runs/:id', Ids, async (c) => c.json(await sepaRuns.getRun(c.req.valid('param').id)))

app.patch('/sepa/runs/:id', Ids, zValidator('json', SepaRunUpdate), async (c) =>
  c.json(await sepaRuns.updateRun(c.req.valid('param').id, c.req.valid('json'), getOperatorUid(c)))
)

app.delete('/sepa/runs/:id/items/:itemId', Ids, async (c) => {
  const { id, itemId } = c.req.valid('param')
  return c.json(await sepaRuns.removeItem(id, itemId as number, getOperatorUid(c)))
})

/** 202: the mails go out in the background (one worker per run); the page polls GET /sepa/runs/:id */
app.post('/sepa/runs/:id/prenotifications', Ids, async (c) =>
  c.json(await sepaRuns.startPrenotifications(c.req.valid('param').id, getOperatorUid(c)), StatusCodes.ACCEPTED)
)

/** POST, because the first call changes the state; later calls return the stored file */
app.post('/sepa/runs/:id/export', Ids, async (c) => {
  const file = await sepaRuns.exportRun(c.req.valid('param').id, getOperatorUid(c))
  return new Response(file.xml, {
    status: StatusCodes.OK,
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'content-disposition': `attachment; filename="${file.filename}"`,
      'x-content-sha256': file.sha256,
      'cache-control': 'no-store',
    },
  })
})

app.post('/sepa/runs/:id/cancel', Ids, async (c) => c.json(await sepaRuns.cancelRun(c.req.valid('param').id, getOperatorUid(c))))

/** Return debit of an exported run's item; the dunning case and the member flags follow (services/sepaReturns.ts) */
app.post('/sepa/runs/:id/items/:itemId/return', Ids, zValidator('json', SepaItemReturn), async (c) => {
  const { id, itemId } = c.req.valid('param')
  await sepaReturns.markReturned(id, itemId as number, c.req.valid('json'), getOperatorUid(c))
  return c.json(await sepaRuns.getRun(id))
})

/** Undo, within 7 Berlin days after it was entered (UNDO_DAYS) */
app.delete('/sepa/runs/:id/items/:itemId/return', Ids, async (c) => {
  const { id, itemId } = c.req.valid('param')
  await sepaReturns.undoReturn(id, itemId as number, getOperatorUid(c))
  return c.json(await sepaRuns.getRun(id))
})
