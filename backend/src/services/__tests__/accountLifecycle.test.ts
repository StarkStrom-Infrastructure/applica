// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { classifyAccounts, runAccountLifecycle, type LifecycleInput } from '../accountLifecycle'

const NOW = new Date('2026-11-25T12:00:00Z')
const ak = (username: string, over: Partial<{ lastLogin: Date | null; dateJoined: Date | null; isSuperuser: boolean }> = {}) => ({
  pk: 1,
  username,
  lastLogin: null,
  dateJoined: new Date('2024-01-01T00:00:00Z'),
  isSuperuser: false,
  ...over,
})

const base = (over: Partial<LifecycleInput> = {}): LifecycleInput => ({
  today: '2026-11-25',
  graceDays: 30,
  dormantMonths: 12,
  now: NOW,
  rows: [],
  groupUids: new Set(),
  keep: new Set(),
  allowed: new Set(),
  authentik: [],
  ...over,
})

describe('classifyAccounts', () => {
  test('active members and members inside the grace period are not touched', () => {
    const { report, toLock } = classifyAccounts(
      base({
        rows: [
          { ldapUid: 'a', endDate: null },
          { ldapUid: 'b', endDate: '2026-12-31' },
          { ldapUid: 'c', endDate: '2026-11-10' },
        ],
        groupUids: new Set(['a', 'b', 'c']),
        allowed: new Set(['a', 'b', 'c']),
        authentik: [ak('a'), ak('b'), ak('c')],
      })
    )
    expect(report.exited).toBe(0)
    expect(toLock).toEqual([])
    expect(report.dormantNeverLoggedIn).toBe(0)
  })

  test('left members with a group entry or an active authentik user are locked (case-insensitive)', () => {
    const { report, toLock } = classifyAccounts(
      base({
        rows: [
          { ldapUid: 'Old1', endDate: '2026-01-31' },
          { ldapUid: 'old2', endDate: '2025-06-30' },
          { ldapUid: 'old3', endDate: '2025-06-30' },
        ],
        groupUids: new Set(['old1']),
        allowed: new Set(['old1', 'old2', 'old3']),
        authentik: [ak('OLD2', { lastLogin: new Date('2026-10-01T00:00:00Z') })],
      })
    )
    expect(report).toMatchObject({ exited: 3, exitedInGroup: 1, exitedAuthentikActive: 1, toLock: 2, protectedAccounts: 0 })
    expect(toLock.sort()).toEqual(['old1', 'old2'])
  })

  test('board, leaders, kept and accounts outside the people tree are protected', () => {
    const { report, toLock } = classifyAccounts(
      base({
        rows: [
          { ldapUid: 'board', endDate: '2025-01-01' },
          { ldapUid: 'outside', endDate: '2025-01-01' },
        ],
        groupUids: new Set(['board', 'outside']),
        keep: new Set(['board']),
        allowed: new Set(['board']),
      })
    )
    expect(report.protectedAccounts).toBe(2)
    expect(toLock).toEqual([])
  })

  test('authentik not available: nulls, group-only locks stay possible', () => {
    const { report, toLock } = classifyAccounts(
      base({
        rows: [{ ldapUid: 'x', endDate: '2025-01-01' }],
        groupUids: new Set(['x']),
        allowed: new Set(['x']),
        authentik: null,
      })
    )
    expect(report.exitedAuthentikActive).toBeNull()
    expect(report.dormantNeverLoggedIn).toBeNull()
    expect(toLock).toEqual(['x'])
  })

  test('dormant: never logged in vs stale login; recent joiners, superusers, kept and members are not counted', () => {
    const { report } = classifyAccounts(
      base({
        rows: [{ ldapUid: 'member', endDate: null }],
        keep: new Set(['kept']),
        authentik: [
          ak('never1'),
          ak('never2'),
          ak('stale', { lastLogin: new Date('2025-01-01T00:00:00Z') }),
          ak('fresh', { lastLogin: new Date('2026-11-01T00:00:00Z') }),
          ak('newbie', { dateJoined: new Date('2026-09-01T00:00:00Z') }),
          ak('root', { isSuperuser: true }),
          ak('kept'),
          ak('member'),
        ],
      })
    )
    expect(report.dormantNeverLoggedIn).toBe(2)
    expect(report.dormantStaleLogin).toBe(1)
  })
})

describe('runAccountLifecycle', () => {
  test('mode off does nothing and touches neither LDAP nor the database', async () => {
    expect(await runAccountLifecycle({ mode: 'off', graceDays: 30, dormantMonths: 12 })).toBeNull()
  })
})
