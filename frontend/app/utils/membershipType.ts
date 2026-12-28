// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
export function getMembershipTypeLabel(type: string, t: (key: string) => string): string {
  const keys: Record<string, string> = {
    regular: 'members.form.membershipType.options.regular',
    supporting: 'members.form.membershipType.options.supporting',
    honorary: 'members.form.membershipType.options.honorary',
  }
  const key = keys[type]
  return key ? t(key) : type
}

export type TagSeverity = 'primary' | 'success' | 'warning' | 'info' | 'danger'

export function getMembershipTypeSeverity(type: string): TagSeverity {
  const severities: Record<string, TagSeverity> = {
    regular: 'info',
    supporting: 'success',
    honorary: 'warning',
  }
  return severities[type] || 'info'
}
