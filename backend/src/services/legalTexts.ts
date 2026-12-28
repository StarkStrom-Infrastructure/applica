// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { sql } from 'drizzle-orm'
import { db } from '../db/db'
import { logger } from '../common/logger'
import { missingVersions } from '../common/declarations'

/**
 * Applications store the declarations version they accepted; the PDF needs
 * that version's texts (common/declarations.ts). Returns the stored versions
 * the loaded LEGAL_TEXTS_DIR cannot print and logs them as an error.
 * Used at startup and by the readiness check (component "legalTexts").
 */
export async function checkLegalTexts(): Promise<string[]> {
  const rows = (await db.execute(
    sql`select distinct declarations_version as version from membership_applications where declarations_version is not null`
  )) as unknown as { version?: string | null }[]
  const missing = missingVersions(rows.map((r) => r.version).filter((v): v is string => typeof v === 'string' && v !== ''))
  if (missing.length > 0) {
    logger.error('Legal texts missing for declarations versions in use; their application PDFs cannot be created', {
      missing,
      hint: 'add declarations-archive/<version>.json to LEGAL_TEXTS_DIR',
    })
  }
  return missing
}
