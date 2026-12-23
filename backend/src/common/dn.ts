/** DNs compare case-insensitively and regardless of blanks around separators */
export const normalizeDn = (dn: string): string =>
  dn.split(/(?<!\\),/).map((rdn) => rdn.trim().replace(/\s*=\s*/, '=')).join(',').toLowerCase()
