// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const LOCALES = join(import.meta.dir, '..', 'i18n', 'locales')

/** key -> the placeholders of its message */
function messages(locale: string): Map<string, string> {
  const found = new Map<string, string>()
  const walk = (value: unknown, key: string): void => {
    if (typeof value === 'string') {
      found.set(key, [...new Set(value.match(/\{\w+\}/g))].sort().join())
      return
    }
    for (const [name, child] of Object.entries(value as object)) walk(child, key ? `${key}.${name}` : name)
  }
  for (const file of readdirSync(join(LOCALES, locale))) walk(JSON.parse(readFileSync(join(LOCALES, locale, file), 'utf8')), '')
  return found
}

test('German and English have the same messages with the same placeholders', () => {
  expect(Object.fromEntries(messages('de'))).toEqual(Object.fromEntries(messages('en')))
})
