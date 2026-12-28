// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
export type SlackAccount = {
  id: string
  name: string
  email: string | null
  guest: boolean
  /** Membership end date of a former member with this address */
  endDate: string | null
}

export type SlackStatus = { running: boolean; lastAttemptAt: string | null; lastError: boolean }
export type SlackResponse = { status: SlackStatus; report: SlackReport | null }

export type SlackReport = {
  fetchedAt: string | null
  /** Slack sent no email addresses (scope users:read.email missing) */
  emailsMissing: boolean
  counts: {
    slackAccounts: number
    activeMembers: number
    slackWithoutMembership: number
    membersWithoutSlack: number
    unmatchedGuests: number
  }
  slackWithoutMembership: SlackAccount[]
  membersWithoutSlack: { name: string; email: string | null }[]
  unmatchedGuests: SlackAccount[]
  /** LDAP could not be read: its addresses were not used */
  ldapDegraded: boolean
  /** Same unique name, different address: for review, not counted as matched */
  likelyMatches: { slack: SlackAccount; member: { name: string; email: string | null } }[]
}
