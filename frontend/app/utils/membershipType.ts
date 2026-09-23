export function getMembershipTypeLabel(type: string, t: (key: string) => string): string {
  const keys: Record<string, string> = {
    regular: 'members.form.membershipType.options.regular',
    supporting: 'members.form.membershipType.options.supporting',
    honorary: 'members.form.membershipType.options.honorary',
  }
  const key = keys[type]
  return key ? t(key) : type
}

export function getMembershipTypeSeverity(type: string): string {
  const severities: Record<string, string> = {
    regular: 'info',
    supporting: 'success',
    honorary: 'warning',
  }
  return severities[type] || 'info'
}
