// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { buildReport, loadLdapEmails, plainName, type MemberRow } from '../slackReport'
import { overrideLdap } from '../../ldap'
import type { SlackUser } from '../slackClient'

const today = '2026-11-14'
const at = new Date('2026-11-14T03:00:00Z')
const slack = (id: string, email: string | null, extra: Partial<SlackUser> = {}): SlackUser => ({ id, name: `S ${id}`, email, deleted: false, guest: false, ...extra })
const member = (first: string, emailPrivate: string | null, end: string | null = null, emailUniversity: string | null = null): MemberRow => ({
  firstName: first,
  lastName: 'M',
  emailPrivate,
  emailUniversity,
  membershipEndDate: end,
})

describe('buildReport', () => {
  test('matches case-insensitively on either member address', () => {
    const r = buildReport(
      { users: [slack('U1', 'anna@example.org'), slack('U2', 'bob@uni.example.org')], fetchedAt: at },
      [member('Anna', 'ANNA@Example.org'), member('Bob', 'bob@private.example.org', null, 'Bob@Uni.example.org')],
      today
    )
    expect(r.slackWithoutMembership).toEqual([])
    expect(r.membersWithoutSlack).toEqual([])
    expect(r.counts).toMatchObject({ slackAccounts: 2, activeMembers: 2 })
  })

  test('ended memberships count as ex-members with their end date; today and the future stay active', () => {
    const r = buildReport(
      { users: [slack('U1', 'gone@example.org'), slack('U2', 'today@example.org'), slack('U3', 'later@example.org'), slack('U4', 'stranger@example.org')], fetchedAt: at },
      [member('Gone', 'gone@example.org', '2026-11-13'), member('Today', 'today@example.org', today), member('Later', 'later@example.org', '2027-01-31')],
      today
    )
    expect(r.slackWithoutMembership.map((a) => [a.email, a.endDate])).toEqual([
      ['gone@example.org', '2026-11-13'],
      ['stranger@example.org', null],
    ])
    expect(r.membersWithoutSlack).toEqual([])
  })

  test('active members without a Slack account are listed, ended ones are not', () => {
    const r = buildReport(
      { users: [slack('U1', 'anna@example.org')], fetchedAt: at },
      [member('Anna', 'anna@example.org'), member('Carl', 'carl@example.org'), member('Nomail', null), member('Old', 'old@example.org', '2020-01-01')],
      today
    )
    expect(r.membersWithoutSlack.map((m) => m.name)).toEqual(['Carl M', 'Nomail M'])
    expect(r.counts.membersWithoutSlack).toBe(2)
  })

  test('deactivated accounts are ignored and guests are reported separately', () => {
    const r = buildReport(
      {
        users: [slack('U1', 'x@example.org', { deleted: true }), slack('U2', 'g@example.org', { guest: true }), slack('U3', 'm@example.org', { guest: true })],
        fetchedAt: at,
      },
      [member('M', 'm@example.org')],
      today
    )
    expect(r.counts).toMatchObject({ slackAccounts: 2, slackWithoutMembership: 0, unmatchedGuests: 1 })
    expect(r.unmatchedGuests.map((g) => g.id)).toEqual(['U2'])
    expect(r.membersWithoutSlack).toEqual([])
  })

  test('an account without an email is unmatched', () => {
    const r = buildReport({ users: [slack('U1', null), slack('U2', 'x@example.org'), slack('U3', 'y@example.org')], fetchedAt: at }, [member('Anna', 'anna@example.org')], today)
    expect(r.slackWithoutMembership.map((a) => a.id).sort()).toEqual(['U1', 'U2', 'U3'])
    expect(r.membersWithoutSlack.length).toBe(1)
  })

  test('flags missing email addresses (scope users:read.email) and reports nothing else', () => {
    const r = buildReport({ users: [slack('U1', null), slack('U2', null), slack('U3', 'a@example.org')], fetchedAt: at }, [member('Anna', 'a@example.org')], today)
    expect(r.emailsMissing).toBe(true)
    expect(r.slackWithoutMembership).toEqual([])
    expect(r.membersWithoutSlack).toEqual([])
    expect(buildReport({ users: [slack('U1', 'a@example.org')], fetchedAt: at }, [member('Anna', 'a@example.org')], today).emailsMissing).toBe(false)
  })

  test('end dates as Date objects or with a time part compare the same', () => {
    const rows = [
      { ...member('Gone', 'gone@example.org'), membershipEndDate: new Date('2026-11-13T00:00:00Z') },
      { ...member('Today', 'today@example.org'), membershipEndDate: '2026-11-14T00:00:00' },
    ]
    const r = buildReport({ users: [slack('U1', 'gone@example.org'), slack('U2', 'today@example.org')], fetchedAt: at }, rows, today)
    expect(r.slackWithoutMembership.map((a) => [a.email, a.endDate])).toEqual([['gone@example.org', '2026-11-13']])
  })

  test('LDAP mail and alias addresses of the linked account match', () => {
    const r = buildReport(
      { users: [slack('U1', 'alias@example.org'), slack('U2', 'main@club.example'), slack('U3', 'x@example.org')], fetchedAt: at },
      [{ ...member('Anna', 'anna@example.org'), ldapEmails: ['Main@club.example', 'alias@example.org'] }],
      today
    )
    expect(r.slackWithoutMembership.map((a) => a.email)).toEqual(['x@example.org'])
    expect(r.membersWithoutSlack).toEqual([])
  })

  test('ended members show their end date through an LDAP address', () => {
    const r = buildReport({ users: [slack('U1', 'old@club.example')], fetchedAt: at }, [{ ...member('Old', null, '2025-12-31'), ldapEmails: ['old@club.example'] }], today)
    expect(r.slackWithoutMembership.map((a) => a.endDate)).toEqual(['2025-12-31'])
  })

  test('club address vorname.nachname@ matches with umlauts transliterated, only while unique', () => {
    const named = (first: string, last: string): MemberRow => ({ ...member(first, null), lastName: last })
    const r = buildReport(
      { users: [slack('U1', 'jose.mueller@club.example'), slack('U2', 'sam.lee@club.example')], fetchedAt: at },
      [named('José', 'Müller'), named('Sam', 'Lee'), named('Sam', 'Lee')],
      today,
      false,
      'club.example'
    )
    expect(r.slackWithoutMembership.map((a) => a.email)).toEqual(['sam.lee@club.example'])
    expect(r.membersWithoutSlack.map((m) => m.name)).toEqual(['Sam Lee', 'Sam Lee'])
  })

  test('unique name matches are listed as likely, not counted as matched', () => {
    const named = (first: string, last: string, mail: string): MemberRow => ({ ...member(first, mail), lastName: last })
    const r = buildReport(
      {
        users: [
          slack('U1', 'ada@gmail.example', { name: 'ada', realName: 'Ada Lovelace' }),
          slack('U2', 'bo@gmail.example', { name: 'Smith, Bo', realName: 'Bo Smith' }),
          slack('U3', 'bo2@gmail.example', { name: 'Bo Smith' }),
          slack('U4', 'zed@gmail.example', { name: 'Zed Zed' }),
        ],
        fetchedAt: at,
      },
      [named('Ada', 'Lovelace', 'ada@private.example'), named('Bo', 'Smith', 'bo@private.example')],
      today
    )
    expect(r.counts).toMatchObject({ slackWithoutMembership: 4, membersWithoutSlack: 2 })
    expect(r.likelyMatches).toHaveLength(1)
    expect(r.likelyMatches[0]).toMatchObject({ slack: { id: 'U1' }, member: { name: 'Ada Lovelace', email: 'ada@private.example' } })
  })

  test('a name match is not offered for a member who already has a Slack account', () => {
    const r = buildReport(
      { users: [slack('U1', 'ada@example.org', { name: 'Ada A' }), slack('U2', 'other@example.org', { name: 'Ada A' })], fetchedAt: at },
      [{ ...member('Ada', 'ada@example.org'), lastName: 'A' }],
      today
    )
    expect(r.likelyMatches).toEqual([])
  })

  test('a club address is not given to a namesake of an ended member', () => {
    const named = (end: string | null): MemberRow => ({ ...member('Sam', null, end), lastName: 'Lee' })
    const r = buildReport({ users: [slack('U1', 'sam.lee@club.example')], fetchedAt: at }, [named('2024-01-01'), named(null)], today, false, 'club.example')
    expect(r.slackWithoutMembership).toHaveLength(1)
    const alone = buildReport({ users: [slack('U1', 'sam.lee@club.example')], fetchedAt: at }, [named('2024-01-01')], today, false, 'club.example')
    expect(alone.slackWithoutMembership.map((a) => a.endDate)).toEqual(['2024-01-01'])
  })

  test('no club address is guessed without a mail domain', () => {
    const row = { ...member('Sam', null), lastName: 'Lee' }
    const r = buildReport({ users: [slack('U1', 'sam.lee@club.example')], fetchedAt: at }, [row], today)
    expect(r.slackWithoutMembership).toHaveLength(1)
    expect(r.membersWithoutSlack).toHaveLength(1)
  })

  test('degraded LDAP is passed through', () => {
    expect(buildReport({ users: [slack('U1', 'a@example.org')], fetchedAt: at }, [], today, true).ldapDegraded).toBe(true)
    expect(buildReport({ users: [slack('U1', 'a@example.org')], fetchedAt: at }, [], today).ldapDegraded).toBe(false)
  })
})

describe('plainName', () => {
  test('transliterates precomposed and decomposed umlauts and common Latin letters', () => {
    expect(plainName('Müller')).toBe('mueller')
    expect(plainName('Mu\u0308ller')).toBe('mueller')
    expect(plainName('Ärger-Öl Weiß')).toBe('aergeroelweiss')
    expect(plainName('Søren Łukasz Ælfric')).toBe('sorenlukaszaelfric')
    expect(plainName('José')).toBe('jose')
  })
})

describe('loadLdapEmails', () => {
  test('reads mail and mailAlias per lower-cased uid', async () => {
    const restore = overrideLdap({
      getLdapClient: async (): Promise<never> =>
        ({ search: async () => ({ searchEntries: [{ dn: 'x', uid: 'Anna', mail: 'A@Example.org', mailAlias: ['b@example.org', 'c@example.org'] }, { dn: 'y', uid: 'bob' }] }) }) as never,
      safeUnbind: async (): Promise<void> => undefined,
    })
    try {
      const r = await loadLdapEmails()
      expect(r.ok).toBe(true)
      expect(r.byUid.get('anna')).toEqual(['a@example.org', 'b@example.org', 'c@example.org'])
      expect(r.byUid.get('bob')).toEqual([])
    } finally {
      restore()
    }
  })

  test('reports a failure instead of hiding it', async () => {
    const restore = overrideLdap({
      getLdapClient: async (): Promise<never> => {
        throw new Error('LDAP unavailable')
      },
      safeUnbind: async (): Promise<void> => undefined,
    })
    try {
      const r = await loadLdapEmails()
      expect(r.ok).toBe(false)
      expect(r.byUid.size).toBe(0)
    } finally {
      restore()
    }
  })
})
