// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { COLUMNS, CsvError, MAX_IMPORT_ROWS, csvCell, decodeCsv, detectDelimiter, formulaSafe, parseCsv, readMemberCsv, templateCsv, toCsv } from '../memberCsv'

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s)
/** Windows-1252 for the few characters the tests need */
const cp1252 = (s: string): Uint8Array => Uint8Array.from([...s].map((c) => ({ ä: 0xe4, ö: 0xf6, ü: 0xfc, ß: 0xdf, Ä: 0xc4 } as Record<string, number>)[c] ?? c.charCodeAt(0)))

describe('decodeCsv', () => {
  test('UTF-8 with and without BOM', () => {
    expect(decodeCsv(bytes('﻿Vorname;Straße'))).toBe('Vorname;Straße')
    expect(decodeCsv(bytes('Vorname;Straße'))).toBe('Vorname;Straße')
  })
  test('Windows-1252 when the bytes are not UTF-8', () => {
    expect(decodeCsv(cp1252('Fakultät;Straße;Müller'))).toBe('Fakultät;Straße;Müller')
  })
})

describe('parseCsv', () => {
  test('semicolon and comma are detected', () => {
    expect(parseCsv('a;b;c\r\n1;2;3\r\n')).toEqual([['a', 'b', 'c'], ['1', '2', '3']])
    expect(parseCsv('a,b,c\n1,2,3')).toEqual([['a', 'b', 'c'], ['1', '2', '3']])
    expect(detectDelimiter('"a;b",c,d\n')).toBe(',')
    expect(detectDelimiter('a\n')).toBe(';')
  })
  test('quoted fields hold delimiters, quotes and line breaks', () => {
    expect(parseCsv('a;b\n"x;y";"say ""hi"""\n"two\nlines";z')).toEqual([['a', 'b'], ['x;y', 'say "hi"'], ['two\nlines', 'z']])
  })
  test('blank lines are dropped, a last line without line break counts', () => {
    expect(parseCsv('a;b\n\n1;2\n;\n3;4')).toEqual([['a', 'b'], ['1', '2'], ['3', '4']])
  })
  test('quotes inside an unquoted field stay literal', () => {
    expect(parseCsv('a;b\nHans "Sepp" Müller;5" Zoll')).toEqual([['a', 'b'], ['Hans "Sepp" Müller', '5" Zoll']])
  })
  test('an unterminated quote is an error', () => {
    expect(() => parseCsv('a;b\n"x;y')).toThrow(CsvError)
  })
})

describe('readMemberCsv', () => {
  test('maps German headers, key names and loose spelling', () => {
    const csv = readMemberCsv(bytes('vorname;NACHNAME;start datum;emailPrivate;Hochschul E-Mail\nA;B;01.01.2024;a@example.org;'))
    expect(csv.rows).toHaveLength(1)
    expect(csv.rows[0]).toMatchObject({ line: 2, cells: { firstName: 'A', lastName: 'B', membershipStartDate: '01.01.2024', emailPrivate: 'a@example.org', emailUniversity: '' } })
  })
  test('unknown, duplicate and missing required columns are refused', () => {
    const detail = (csv: string): string[] | undefined => {
      try {
        readMemberCsv(bytes(csv))
      } catch (err) {
        return (err as CsvError).detail
      }
      return undefined
    }
    expect(detail('Vorname;Nachname;Startdatum;Haarfarbe\n')).toEqual(['Haarfarbe'])
    expect(() => readMemberCsv(bytes('Vorname;Vorname;Nachname;Startdatum\n'))).toThrow(/twice/)
    expect(detail('Vorname;Nachname\nA;B')).toEqual(['Startdatum'])
    expect(() => readMemberCsv(bytes(''))).toThrow(/empty/)
  })
  test('too many rows', () => {
    const body = Array.from({ length: MAX_IMPORT_ROWS + 1 }, () => 'A;B;2024-01-01').join('\n')
    expect(() => readMemberCsv(bytes(`Vorname;Nachname;Startdatum\n${body}`))).toThrow(/At most/)
  })
  test('a short row leaves the missing cells empty', () => {
    expect(readMemberCsv(bytes('Vorname;Nachname;Startdatum\nA')).rows[0]?.cells.lastName).toBe('')
  })
})

describe('template', () => {
  const template = templateCsv()
  test('UTF-8 BOM, semicolon, CRLF, header plus one example row', () => {
    expect(template.startsWith('﻿')).toBe(true)
    expect(template.split('\r\n').filter(Boolean)).toHaveLength(2)
    expect(template.split('\r\n')[0]).toContain(';')
  })
  test('reads back as the same columns', () => {
    const csv = readMemberCsv(new TextEncoder().encode(template))
    expect(csv.headers.size).toBe(COLUMNS.length)
    expect(csv.rows[0]?.cells.firstName).toBe('Erika')
  })
  test('the headers are the German field labels of the member form', () => {
    const de = JSON.parse(readFileSync(new URL('../../../../frontend/i18n/locales/de/members.json', import.meta.url), 'utf8')) as { members: { fields: Record<string, string> } }
    for (const c of COLUMNS) expect(c.header).toBe(de.members.fields[c.key as string])
  })
})

describe('formula safety', () => {
  test.each(['=1+1', '+49', '-1', '@SUM(A1)', '\tx', '\rx'])('%j is prefixed', (v) => {
    expect(formulaSafe(v)).toBe(`'${v}`)
  })
  test('plain text and quoting', () => {
    expect(formulaSafe('Müller')).toBe('Müller')
    // a program set to another separator starts a cell there
    expect(formulaSafe('x;=1+1;y,@a\n-2')).toBe("x;'=1+1;y,'@a\n'-2")
    expect(formulaSafe('Haus 3, Hof - links')).toBe('Haus 3, Hof - links')
    expect(csvCell('a;b')).toBe('"a;b"')
    expect(csvCell('say "x"')).toBe('"say ""x"""')
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`)
    expect(toCsv([['=x', 1, null]])).toBe("﻿'=x;1;\r\n")
  })
})
