// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { translateChoice } from '../translatedChoice'

const de = [{ key: 'other', value: 'Sonstige' }]
const en = [{ key: 'other', value: 'Other' }]

describe('translateChoice', () => {
  test('follows a language switch', () => {
    expect(translateChoice('Sonstige', de, en)).toBe('Other')
    expect(translateChoice('', de, en)).toBe('')
  })
})
