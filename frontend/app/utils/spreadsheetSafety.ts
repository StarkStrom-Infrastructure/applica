/**
 * Neutralize CSV/XLSX formula injection: Excel/Sheets treat a cell starting
 * with = + - @ (and, in some versions, a leading tab or carriage return) as a
 * formula, which can be abused to exfiltrate data or run
 * commands when a user opens an export containing attacker-controlled text
 * (e.g. a member's name or notes field). Prefixing with a single quote makes
 * spreadsheet apps treat the value as plain text instead.
 */
const FORMULA_TRIGGER_CHARS = new Set(['=', '+', '-', '@', '\t', '\r'])

export function sanitizeForSpreadsheet(value: unknown): string {
  if (value === null || value === undefined) return ''
  const str = String(value)
  if (str.length > 0 && FORMULA_TRIGGER_CHARS.has(str[0] as string)) {
    return `'${str}`
  }
  return str
}
