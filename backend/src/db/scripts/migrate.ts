// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-FileCopyrightText: 2024 k3dom <https://github.com/k3dom>
// SPDX-License-Identifier: GPL-3.0-only
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { migrateDb } from '../db'
import { logger } from '../../common/logger'

async function runMigrations(): Promise<void> {
  try {
    logger.info('running database migrations...')
    await migrate(migrateDb, {
      migrationsFolder: 'src/db/migrations',
    })
    logger.info('database migrations completed successfully')
  } catch (err) {
    logger.error('migration failed', { err: String(err) })
    process.exit(1)
  }

  process.exit()
}

runMigrations()
