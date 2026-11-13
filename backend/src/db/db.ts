import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema'
import { getConfig } from '../config'

// Database connection solely for running migrations
const migrationClient = postgres(getConfig().databaseUrl, {
  max: 1,
})
export const migrateDb = drizzle(migrationClient)

// Database connection for client use
const queryClient = postgres(getConfig().databaseUrl)
export const db = drizzle(queryClient, { schema })
