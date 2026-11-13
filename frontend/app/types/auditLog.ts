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
