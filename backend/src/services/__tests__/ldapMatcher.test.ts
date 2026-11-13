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
