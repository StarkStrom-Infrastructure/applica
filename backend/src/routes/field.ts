import { Hono } from 'hono'
import { db } from '../db'
import { requireAuth } from '../middleware/auth'

export const app = new Hono().basePath('/fields')

// Protect all routes - requires authentication
app.use('/*', requireAuth())

app.get('/', async (c) => {
  const dbResult = await db.query.fields.findMany()

  return c.json(dbResult)
})
