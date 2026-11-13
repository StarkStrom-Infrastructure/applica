import { Hono } from 'hono'
import { db } from '../db'
import { requireFieldLeader } from '../middleware/auth'

export const app = new Hono().basePath('/fields')

// Protect all routes - requires authentication
app.use('/*', requireFieldLeader())

app.get('/', async (c) => {
  const dbResult = await db.query.fields.findMany()

  return c.json(dbResult)
})
