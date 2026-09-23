import { Hono } from 'hono'
import { db } from '../db'
import { requireAuth } from '../middleware/auth'

export const app = new Hono().basePath('/courses')

// Protect all routes - requires authentication
app.use('/*', requireAuth())

app.get('/', async (c) => {
  const dbResult = await db.query.courses.findMany()

  return c.json(dbResult)
})
