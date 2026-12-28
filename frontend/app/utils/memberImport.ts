// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/** Shapes of the CSV member import API (backend routes/memberImport.ts) and small helpers for the dialog */

export type ImportRowStatus = 'create' | 'skip-duplicate' | 'error'

export type ImportRowResult = {
  row: number
  status: ImportRowStatus
  issues: Array<{ field: string; code: string; params?: Record<string, string | number> }>
  warnings: string[]
  duplicateOf?: { kind: 'existing' | 'file'; row?: number; by: 'email' | 'name_birth_date' }
  preview: { membershipNumber: string | null; firstName: string; lastName: string; email: string | null; startDate: string | null }
}

export type ImportDryRun = {
  token: string
  expiresAt: string
  counts: { total: number; create: number; skipDuplicate: number; error: number; warning: number }
  rows: ImportRowResult[]
}

export type ImportCommitResult = {
  imported: number
  skippedDuplicates: number
  errors: number
  linkedToLdap: number
  unmatchedMembers: number
}

/** i18n key suffix of a duplicate's reason */
export function duplicateReasonKey(d: NonNullable<ImportRowResult['duplicateOf']>): string {
  return `${d.kind === 'file' ? 'file' : 'existing'}${d.by === 'email' ? 'Email' : 'Name'}`
}

export const IMPORT_MAX_BYTES = 1024 * 1024
