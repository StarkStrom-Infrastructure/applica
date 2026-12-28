// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import type { LdapUser } from '../../models/ldapUser'
import type { MemberIdentity } from '../memberService'
import * as matcher from '../ldapMatchScore'

// The pure part of the matcher: no LDAP, no database, no module mocks

const ldap = (uid: string, givenName: string, sn: string, mail = `${uid}@example.org`): LdapUser =>
  ({ uid, givenName, sn, mail }) as LdapUser

const member = (
  id: number,
  firstName: string,
  lastName: string,
  email: string | null = null
): MemberIdentity =>
  ({
    id,
    firstName,
    lastName,
    emailUniversity: null,
    emailPrivate: email,
    ldapUid: null,
    membershipNumber: null,
  }) as MemberIdentity

describe('ldapMatcher first name check', () => {
  const anna = ldap('amueller', 'Anna', 'Müller')

  test('siblings with same surname and initial are not matched via generated uid', () => {
    const users = [anna]
    const p = matcher.proposeFor(member(1, 'Andreas', 'Müller'), users)
    expect(p.proposedUser).toBeNull()
    expect(p.isUnmatched).toBe(true)
  })

  test('same surname and same private mail still needs the first name', () => {
    const m = member(1, 'Andreas', 'Müller', 'amueller@example.org')
    expect(matcher.scoreLdapUserMatch(m, anna)).toBe(0)
    expect(matcher.findBestLdapMatch(m, [anna])).toBeNull()
  })

  test('matching first name links, case and umlaut insensitive', () => {
    const jose = ldap('jmueller', 'JÜRGEN', 'Müller')
    const users = [anna, jose]
    const p = matcher.proposeFor(member(2, 'Jürgen', 'Müller'), users)
    expect(p.proposedUser?.uid).toBe('jmueller')
    const q = matcher.proposeFor(member(3, 'Juergen', 'Müller'), users)
    expect(q?.proposedUser?.uid).toBe('jmueller')
  })

  test('alternatives never contain other first names', () => {
    const users = [anna, ldap('amueller2', 'Anna', 'Müller'), ldap('xmueller', 'Xaver', 'Müller')]
    const p = matcher.proposeFor(member(4, 'Anna', 'Müller'), users)
    expect(p.alternativeMatches.every((u) => u.givenName === 'Anna')).toBe(true)
  })
})

describe('automatic linking (autoLinkTarget)', () => {
  const mail = (uid: string, email: string): LdapUser => ldap(uid, 'Anna', 'Müller', email)
  const proposalFor = (m: MemberIdentity, users: LdapUser[]): ReturnType<typeof matcher.proposeFor> =>
    matcher.proposeFor(m, users)

  test('the exact mail address of an unlinked account links', () => {
    const users = [mail('amueller', 'anna@example.org')]
    const m = member(1, 'Anna', 'Müller', 'Anna@Example.org')
    expect(matcher.autoLinkTarget(m, proposalFor(m, users), new Set())?.uid).toBe('amueller')
  })

  test('a name-only match stays a proposal', () => {
    const users = [mail('amueller', 'someone-else@example.org')]
    const m = member(1, 'Anna', 'Müller', 'anna@example.org')
    const proposal = proposalFor(m, users)
    expect(proposal.proposedUser?.uid).toBe('amueller')
    expect(matcher.autoLinkTarget(m, proposal, new Set())).toBeNull()
  })

  test('the generated uid alone is not enough, a reused uid must not link', () => {
    const users = [mail('amueller', 'new-owner@example.org')]
    const m = member(1, 'Anna', 'Müller')
    expect(matcher.proposeFor(m, users).proposedUser?.uid).toBe('amueller')
    expect(matcher.autoLinkTarget(m, proposalFor(m, users), new Set())).toBeNull()
  })

  test('an account already linked to a member is never taken', () => {
    const users = [mail('amueller', 'anna@example.org')]
    const m = member(1, 'Anna', 'Müller', 'anna@example.org')
    expect(matcher.autoLinkTarget(m, proposalFor(m, users), new Set(['amueller']))).toBeNull()
  })

  test('a different first name with the same mail does not link', () => {
    const users = [mail('amueller', 'family@example.org')]
    const m = member(1, 'Andreas', 'Müller', 'family@example.org')
    expect(matcher.autoLinkTarget(m, proposalFor(m, users), new Set())).toBeNull()
  })

  test('two candidate accounts are ambiguous', () => {
    const users = [mail('amueller', 'anna@example.org'), mail('amueller2', 'anna@example.org')]
    const m = member(1, 'Anna', 'Müller', 'anna@example.org')
    expect(matcher.autoLinkTarget(m, proposalFor(m, users), new Set())).toBeNull()
  })
})
