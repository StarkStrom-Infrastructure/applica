// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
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
const realDb = drizzle(queryClient, { schema })
let current: typeof realDb = realDb

// Delegates to the current instance so tests can swap it (overrideDb) without module mocks
export const db: typeof realDb = new Proxy(realDb, {
  get(_target, prop) {
    const value: unknown = Reflect.get(current, prop)
    return typeof value === 'function' ? value.bind(current) : value
  },
})

/** Tests only: use `stub` as the database until the returned function is called */
export function overrideDb(stub: unknown): () => void {
  const previous = current
  current = stub as typeof realDb
  return () => {
    current = previous
  }
}

/** Graceful shutdown: let running queries finish (up to `timeoutSec`), then close both pools */
export async function closeDb(timeoutSec = 5): Promise<void> {
  await Promise.allSettled([queryClient.end({ timeout: timeoutSec }), migrationClient.end({ timeout: 0 })])
}
