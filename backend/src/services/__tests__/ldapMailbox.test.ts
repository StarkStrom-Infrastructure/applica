// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { isMailboxAccount } from '../ldapMailbox'

describe('isMailboxAccount', () => {
  test('mailEnabled marks a mailbox account', () => {
    expect(isMailboxAccount({ mail: 'a@example.org', mailEnabled: true }, 'club.de')).toBe(true)
  })
  test('an address in the club domain is a mailbox account', () => {
    expect(isMailboxAccount({ mail: 'A.B@Club.de', mailEnabled: undefined }, 'club.de')).toBe(true)
  })
  test('a private address without mailEnabled is not', () => {
    expect(isMailboxAccount({ mail: 'a@example.org', mailEnabled: false }, 'club.de')).toBe(false)
  })
  test('a lookalike domain is not', () => {
    expect(isMailboxAccount({ mail: 'a@notclub.de', mailEnabled: false }, 'club.de')).toBe(false)
  })
  test('without a configured domain only mailEnabled counts', () => {
    expect(isMailboxAccount({ mail: 'a@club.de', mailEnabled: undefined }, undefined)).toBe(false)
  })
})
