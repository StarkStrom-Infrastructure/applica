// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { resetConfig } from '../../config'

const KEYS = ['DATABASE_URL', 'SMTP_HOST', 'SMTP_PORT', 'LDAP_URL', 'LDAP_BASE_DN', 'LDAP_ADMIN_PASSWORD', 'ORG_MAIL_DOMAIN']
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
Object.assign(process.env, {
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  ORG_MAIL_DOMAIN: 'club.de',
})
resetConfig()

const { updateLdapUser } = await import('../ldapUserService')

afterAll(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  resetConfig()
})

type Entry = { mail: string; mailEnabled?: string }
let entry: Entry = { mail: 'anna@example.org' }
let modifies: Array<{ dn: string; attrs: string[] }> = []

const client = {
  search: async (): Promise<unknown> => ({
    searchEntries: [
      { dn: 'uid=anna,ou=people,dc=example,dc=org', uid: 'anna', givenName: 'G', sn: 'S', cn: 'G S', objectClass: ['inetOrgPerson'], ...entry },
    ],
  }),
  modify: async (dn: string, changes: Array<{ modification: { type: string } }>): Promise<void> => {
    modifies.push({ dn, attrs: changes.map((c) => c.modification.type) })
  },
} as never

beforeEach(() => {
  entry = { mail: 'anna@example.org' }
  modifies = []
})

const update = { mail: 'new@example.org' }

describe('updateLdapUser with keepMailboxMail', () => {
  test('keeps the mail of a mailbox account and reports it', async () => {
    entry = { mail: 'anna@example.org', mailEnabled: 'TRUE' }
    const res = await updateLdapUser(client, 'anna', update, { keepMailboxMail: true })
    expect(res.mailKept).toBe(true)
    expect(modifies).toEqual([])
  })

  test('keeps the mail of an account in the club domain', async () => {
    entry = { mail: 'Anna@Club.de' }
    const res = await updateLdapUser(client, 'anna', update, { keepMailboxMail: true })
    expect(res.mailKept).toBe(true)
    expect(modifies).toEqual([])
  })

  test('writes the mail of a plain account', async () => {
    const res = await updateLdapUser(client, 'anna', update, { keepMailboxMail: true })
    expect(res.mailKept).toBeUndefined()
    expect(modifies[0]?.attrs).toEqual(['mail'])
  })

  test('writes the mail of a mailbox account without the option', async () => {
    entry = { mail: 'anna@example.org', mailEnabled: 'TRUE' }
    await updateLdapUser(client, 'anna', update)
    expect(modifies[0]?.attrs).toEqual(['mail'])
  })

  test('an identical mail (case, spaces) is not reported as kept', async () => {
    entry = { mail: 'anna@example.org', mailEnabled: 'TRUE' }
    const res = await updateLdapUser(client, 'anna', { mail: ' Anna@Example.org ' }, { keepMailboxMail: true })
    expect(res.mailKept).toBeUndefined()
    expect(modifies[0]?.attrs).toEqual(['mail'])
  })

  test('other changes are written, the mail is not', async () => {
    entry = { mail: 'anna@example.org', mailEnabled: 'TRUE' }
    const res = await updateLdapUser(client, 'anna', { ...update, mobile: '123' }, { keepMailboxMail: true })
    expect(res.mailKept).toBe(true)
    expect(modifies[0]?.attrs).toEqual(['mobile'])
  })
})
