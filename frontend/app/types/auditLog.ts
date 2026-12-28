// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
export type AuditLogEntry = {
  id: number
  createdAt: string
  action: string
  actorUid: string
  targetType: string | null
  targetIds: number[] | null
  details: Record<string, unknown> | null
  requestId: string | null
}

export type AuditLogPage = { total: number; items: AuditLogEntry[] }
