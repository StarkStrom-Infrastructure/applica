import { describe, expect, test } from 'bun:test'
import { buildReport, type MemberRow } from '../slackReport'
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
})
