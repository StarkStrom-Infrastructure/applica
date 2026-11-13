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
