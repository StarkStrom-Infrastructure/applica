// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Neutralize CSV/XLSX formula injection: Excel/Sheets treat a cell starting
 * with = + - @ (and, in some versions, a leading tab or carriage return) as a
 * formula, which can be abused to exfiltrate data or run
 * commands when a user opens an export containing attacker-controlled text
 * (e.g. a member's name or notes field). Prefixing with a single quote makes
 * spreadsheet apps treat the value as plain text instead.
 */
// The start of the cell, and of any part behind a separator: a spreadsheet
// set to another separator than ours splits there
const FORMULA_START = /(^|[;,\t\r\n])(?=[=+\-@])|^(?=[\t\r])/g

export function sanitizeForSpreadsheet(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value).replace(FORMULA_START, "$1'")
}

/** A CSV file from rows of cells (the header is the first row), safe to open in a spreadsheet */
export function toCsv(rows: unknown[][]): string {
  const escape = (value: unknown): string => {
    const str = sanitizeForSpreadsheet(value)
    return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str
  }
  return rows.map((row) => row.map(escape).join(',')).join('\n')
}

export const csvBlob = (rows: unknown[][]): Blob => new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8;' })
