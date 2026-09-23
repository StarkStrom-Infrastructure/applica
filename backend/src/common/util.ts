export function getEnv(key: string): string {
  const value = process.env[key]
  if (!value) {
    throw new Error(`Environment variable ${key} is not set`)
  }

  return value
}

const LDAP_NUL = String.fromCharCode(0)

/**
 * Escape special characters in LDAP filter strings to prevent LDAP injection attacks
 * RFC 4515 specifies these characters must be escaped: * ( ) \ NUL
 * See: https://tools.ietf.org/html/rfc4515
 */
export function escapeLdapFilter(input: string): string {
  return input.replace(new RegExp(`[*()\\\\${LDAP_NUL}]`, 'g'), (char) => {
    switch (char) {
      case '*':
        return '\\2a'
      case '(':
        return '\\28'
      case ')':
        return '\\29'
      case '\\':
        return '\\5c'
      case LDAP_NUL:
        return '\\00'
      default:
        return char
    }
  })
}

export function randomPassword(length = 12): string {
  const charset =
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#%&*()_+'

  const passwordArray = new Uint32Array(length)
  crypto.getRandomValues(passwordArray)

  return Array.from(passwordArray, (num) => charset[num % charset.length]).join(
    ''
  )
}

export function normalizeSpecialCharacters(input: string): string {
  return input
    .replace(/Ä/g, 'Ae')
    .replace(/Ö/g, 'Oe')
    .replace(/Ü/g, 'Ue')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ẞ/g, 'SS')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
}
