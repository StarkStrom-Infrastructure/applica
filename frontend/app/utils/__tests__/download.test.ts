// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { saveBlob } from '../openBlob'
import { toCsv } from '../spreadsheetSafety'

describe('toCsv', () => {
  test('quotes separators, quotes and every kind of line break, and defuses formulas', () => {
    expect(toCsv([['a,b', 'c"d', 'e\rf', '=1'], [null, 2]])).toBe('"a,b","c""d","e\rf",\'=1\n,2')
  })
})

describe('toCsv with another separator', () => {
  test('defuses a formula behind a separator', () => {
    expect(toCsv([['x;=1+1;y', 'a,+b']])).toBe("x;'=1+1;y,\"a,'+b\"")
  })
})

describe('saveBlob', () => {
  test('keeps the object URL alive after the click', () => {
    const revoked: string[] = []
    const link = { href: '', download: '', click: () => {} }
    const globals = globalThis as Record<string, unknown>
    const before = { document: globals.document, create: URL.createObjectURL, revoke: URL.revokeObjectURL }
    globals.document = { createElement: () => link }
    URL.createObjectURL = () => 'blob:x'
    URL.revokeObjectURL = (url) => void revoked.push(url)
    try {
      saveBlob(new Blob(['x']), 'x.csv')
      expect(link.download).toBe('x.csv')
      expect(revoked).toEqual([])
    } finally {
      globals.document = before.document
      URL.createObjectURL = before.create
      URL.revokeObjectURL = before.revoke
    }
  })
})
