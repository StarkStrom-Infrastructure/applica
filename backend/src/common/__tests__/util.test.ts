// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { escapeLdapFilter } from '../util'

/**
 * Every LDAP filter in the app is built by string concatenation, so this
 * function is the whole defence against filter injection (RFC 4515).
 */
describe('escapeLdapFilter', () => {
  test('escapes the characters that give a filter its structure', () => {
    expect(escapeLdapFilter('*')).toBe('\\2a')
    expect(escapeLdapFilter('(')).toBe('\\28')
    expect(escapeLdapFilter(')')).toBe('\\29')
    expect(escapeLdapFilter('\\')).toBe('\\5c')
    expect(escapeLdapFilter('\0')).toBe('\\00')
  })

  test('an ordinary username passes through untouched', () => {
    expect(escapeLdapFilter('jdoe')).toBe('jdoe')
    expect(escapeLdapFilter('anna.mueller')).toBe('anna.mueller')
  })

  test('a wildcard cannot be smuggled in to match every account', () => {
    expect(escapeLdapFilter('*')).not.toContain('*')
  })

  test('an attempt to close the filter and append a clause is defused', () => {
    const attack = 'jdoe)(|(uid=*'
    const escaped = escapeLdapFilter(attack)

    expect(escaped).not.toContain(')')
    expect(escaped).not.toContain('(')
    expect(escaped).not.toContain('*')
  })

  test('an empty string stays empty', () => {
    expect(escapeLdapFilter('')).toBe('')
  })
})
