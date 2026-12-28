// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isPlainName } from '../personName'

describe('isPlainName', () => {
  test.each([
    'Max', 'Anne-Marie', "O'Neill", 'O’Brien', 'van der Berg', 'Müller-Lüdenscheidt', 'Zoë', 'Łukasz', 'Nguyễn Thị Minh',
    'Иван', '李', 'J. R. R.', 'J.R.R.', 'St. John', 'St.John', 'Dr. med. Erika', 'Dr.in Erika', 'Mag.a Eva', 'Dipl.Ing. Kurt',
    'M.de Vries', 'Dr.De Luca', 'Ma.de los Angeles', 'Dr.Au', 'Dr.To', 'Prof.Me', 'Mr.No', 'Dr.med.De Vries', 'Martin Luther King Jr.', 'Muster GmbH & Co. KG', 'Erika (Mama)',
  ])('takes %s', (name) => {
    expect(isPlainName(name)).toBe(true)
  })

  test.each([
    'https://example.org', 'http://x', 'www.example.org', 'WWW.EXAMPLE', 'example.com', 'Click EXAMPLE.DE now', 'x.com',
    'bit.ly', 'dr.example.com', 'www.dr.de', 'https://ma.de', 'müller-shop.de', 'evil.com.', 'mail@example.org', 'mailto:x', 'tel:0123', '192.0.2.1', 'a/b', 'a\\b',
    'ex\u200bample.com', 'ｅｘａｍｐｌｅ．ｃｏｍ', 'example。com', 'Max\nMore text', 'Max\u2028More',
  ])('refuses %j', (name) => {
    expect(isPlainName(name)).toBe(false)
  })

  test('a slash is fine where it is asked for, an address still is not', () => {
    expect(isPlainName('Erika Muster c/o Max', { slashes: true })).toBe(true)
    expect(isPlainName('example.org/path', { slashes: true })).toBe(false)
  })

  test('works without lookbehind, which older Safari versions cannot parse', () => {
    const source = readFileSync(join(import.meta.dir, '../personName.ts'), 'utf8')
    expect(source).not.toMatch(/\(\?<[!=]/)
  })

  test('the frontend has the same rule', () => {
    const body = (path: string): string => readFileSync(join(import.meta.dir, path), 'utf8').replace(/^(?:\/\/.*\n)*\/\*\*[\s\S]*?\*\/\n/, '')
    expect(body('../../../../frontend/app/utils/personName.ts')).toBe(body('../personName.ts'))
  })
})

test('oversized input is refused without being scanned', () => {
  const value = '\uFDFA'.repeat(400_000)
  const start = performance.now()
  expect(isPlainName(value)).toBe(false)
  expect(performance.now() - start).toBeLessThan(50)
})
