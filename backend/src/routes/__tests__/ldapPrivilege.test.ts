// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { Hono } from 'hono'
import { signToken } from '../../common/jwt'

/**
 * A field leader must not take over leader or board accounts through
 * /ldap/users or the member link paths. LDAP (an in-memory directory) and
 * the database are stand-ins.
 */

const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  LDAP_BOARD_DN: 'cn=board,dc=example,dc=org',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  TRUST_PROXY: 'true',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()
const SECRET = process.env['JWT_SECRET'] as string

const groups: Record<string, string[]> = {}
const people: Record<string, { dn: string; mail: string; mailEnabled?: string }> = {}
const modified: string[] = []
const deleted: string[] = []

const fakeClient = {
  search: async (dn: string, opts: { scope?: string; filter: string }): Promise<unknown> => {
    if (opts.filter === '(objectClass=*)') return { searchEntries: groups[dn] ? [{ dn, memberUid: groups[dn] }] : [] }
    const member = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1]
    if (member !== undefined) return { searchEntries: (groups[dn] ?? []).includes(member) ? [{ dn }] : [] }
    // uid matches case-insensitively like OpenLDAP; memberuid above stays case-exact
    const asked = (/^\(uid=(.*)\)$/.exec(opts.filter)?.[1] ?? '').toLowerCase()
    const uid = Object.keys(people).find((k) => k.toLowerCase() === asked) ?? ''
    const p = people[uid]
    return {
      searchEntries: p
        ? [{ dn: p.dn, uid, mail: p.mail, mailEnabled: p.mailEnabled, givenName: 'G', sn: 'S', cn: 'G S', objectClass: ['inetOrgPerson'] }]
        : [],
    }
  },
  modify: async (dn: string): Promise<void> => {
    modified.push(dn)
  },
  // Password Modify exop: userIdentity (the DN) is in the request body
  exop: async (_oid: string, value: Buffer): Promise<void> => {
    const dn = Object.values(people).find((p) => value.includes(Buffer.from(p.dn)))?.dn
    if (dn) modified.push(dn)
  },
  del: async (dn: string): Promise<void> => {
    deleted.push(dn)
  },
  unbind: async (): Promise<void> => undefined,
}

const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => fakeClient as never,
  createLdapClient: async (): Promise<never> => {
    throw new Error('not in this test')
  },
  safeUnbind: async (): Promise<void> => undefined,
})

let selectRows: Record<string, unknown>[] = []
function chain(): unknown {
  const query: Record<string, unknown> = {}
  for (const method of ['from', 'limit', 'orderBy', 'set', 'returning', 'where', '$dynamic']) {
    query[method] = (): unknown => query
  }
  query['then'] = (resolve: (rows: unknown[]) => unknown, reject: (err: unknown) => unknown): Promise<unknown> =>
    Promise.resolve(selectRows).then(resolve, reject)
  return query
}
const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({ select: chain, update: chain, insert: chain, delete: chain, query: {} })

const { ldapUser, members } = await import('../index')
const app = new Hono().basePath('/api')
app.route('/', ldapUser.app)
app.route('/', members.app)

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const exp = (): number => Math.floor(Date.now() / 1000) + 600
const token = (uid: string): Promise<string> => signToken({ sub: uid, name: 'P', exp: exp() }, SECRET)

let address = 0
async function call(method: string, path: string, who: string, body?: unknown): Promise<Response> {
  address += 1
  return Promise.resolve(
    app.request(path, {
      method,
      headers: {
        'x-forwarded-for': `198.51.100.${address % 250}`,
        'content-type': 'application/json',
        authorization: `Bearer ${await token(who)}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  )
}

const person = (uid: string, ou = 'ou=people'): { dn: string; mail: string } => ({
  dn: `uid=${uid},${ou},dc=example,dc=org`,
  mail: `${uid}@example.org`,
})

beforeEach(() => {
  for (const key of Object.keys(groups)) delete groups[key]
  for (const key of Object.keys(people)) delete people[key]
  groups['cn=leaders,dc=example,dc=org'] = ['lead', 'lead2', 'boss']
  groups['cn=board,dc=example,dc=org'] = ['boss']
  Object.assign(people, {
    lead: person('lead'),
    lead2: person('lead2'),
    boss: person('boss'),
    anna: person('anna'),
    svc: person('svc', 'ou=services'),
  })
  modified.length = 0
  deleted.length = 0
  selectRows = []
})

const edit = { mail: 'x@example.org', givenName: 'G', sn: 'S' }

describe('PUT /ldap/users/:uid', () => {
  test('a field leader cannot edit another leader or a board member', async () => {
    expect((await call('PUT', '/api/ldap/users/lead2', 'lead', { ...edit, mail: 'lead2@example.org' })).status).toBe(403)
    expect((await call('PUT', '/api/ldap/users/LEAD2', 'lead', { ...edit, mail: 'lead2@example.org' })).status).toBe(403)
    expect((await call('PUT', '/api/ldap/users/boss', 'lead', { ...edit, mail: 'boss@example.org' })).status).toBe(403)
    expect(modified).toEqual([])
  })

  test('a field leader cannot edit accounts outside the people OU', async () => {
    expect((await call('PUT', '/api/ldap/users/svc', 'lead', { ...edit, mail: 'svc@example.org' })).status).toBe(403)
    expect((await call('PUT', '/api/ldap/users/svc', 'boss', { ...edit, mail: 'svc@example.org' })).status).toBe(403)
    expect(modified).toEqual([])
  })

  test('a field leader may edit a plain member but not change its mail', async () => {
    const same = await call('PUT', '/api/ldap/users/anna', 'lead', { ...edit, mail: 'anna@example.org' })
    expect(same.status).toBe(200)
    expect(modified).toEqual([people['anna']?.dn])
    const changed = await call('PUT', '/api/ldap/users/anna', 'lead', edit)
    expect(changed.status).toBe(403)
    expect(modified.length).toBe(1)
  })

  test('the board may change a mail, also of a leader', async () => {
    expect((await call('PUT', '/api/ldap/users/anna', 'boss', edit)).status).toBe(200)
    expect((await call('PUT', '/api/ldap/users/lead2', 'boss', edit)).status).toBe(200)
  })

  test('changing the mail of a mailbox account needs confirmMailboxMail', async () => {
    people['anna'] = { ...people['anna']!, mailEnabled: 'TRUE' }
    const refused = await call('PUT', '/api/ldap/users/anna', 'boss', edit)
    expect(refused.status).toBe(409)
    expect(modified).toEqual([])
    const confirmed = await call('PUT', '/api/ldap/users/anna', 'boss', { ...edit, confirmMailboxMail: true })
    expect(confirmed.status).toBe(200)
    expect(modified).toEqual([people['anna']?.dn])
  })

  test('a mailbox account is edited without the flag when its mail stays', async () => {
    people['anna'] = { ...people['anna']!, mailEnabled: 'TRUE' }
    const res = await call('PUT', '/api/ldap/users/anna', 'lead', { ...edit, mail: ' Anna@Example.org ' })
    expect(res.status).toBe(200)
  })

  test('a leader gets 403 before the mailbox conflict', async () => {
    people['anna'] = { ...people['anna']!, mailEnabled: 'TRUE' }
    expect((await call('PUT', '/api/ldap/users/anna', 'lead', edit)).status).toBe(403)
  })

  test('a password in the body is dropped, never written', async () => {
    const res = await call('PUT', '/api/ldap/users/anna', 'lead', {
      ...edit,
      mail: 'anna@example.org',
      userPassword: 'hunter2hunter2',
    })
    expect(res.status).toBe(200)
    expect(JSON.stringify(await res.json())).not.toContain('hunter2')
  })
})

describe('deleting LDAP users', () => {
  test('is board only', async () => {
    expect((await call('DELETE', '/api/ldap/users/anna', 'lead')).status).toBe(403)
    expect((await call('POST', '/api/ldap/users/batch/delete', 'lead', { uids: ['anna'] })).status).toBe(403)
    expect(deleted).toEqual([])
    expect((await call('DELETE', '/api/ldap/users/anna', 'boss')).status).toBe(200)
    expect(deleted).toEqual([people['anna']?.dn])
  })

  test('never reaches outside the people OU', async () => {
    expect((await call('DELETE', '/api/ldap/users/svc', 'boss')).status).toBe(403)
    expect(deleted).toEqual([])
  })
})

describe('linking members to LDAP users', () => {
  test('a field leader cannot link a leader, board or foreign-tree uid', async () => {
    for (const uid of ['lead2', 'boss', 'svc']) {
      expect((await call('POST', '/api/members/5/link-ldap', 'lead', { ldapUid: uid })).status).toBe(403)
      expect((await call('POST', '/api/members/bulk-link-ldap', 'lead', { links: [{ memberId: 5, ldapUid: uid }] })).status).toBe(403)
    }
  })

  test('a field leader cannot set ldapUid through the member update', async () => {
    selectRows = [{ id: 5, ldapUid: null }]
    expect((await call('PUT', '/api/members/5', 'lead', { ldapUid: 'boss' })).status).toBe(403)
  })

  test('deleting a member that has an LDAP user is board only', async () => {
    selectRows = [{ id: 5, ldapUid: 'anna', firstName: 'A', lastName: 'B' }]
    expect((await call('DELETE', '/api/members/5', 'lead')).status).toBe(403)
    expect(deleted).toEqual([])
  })

  test('deleting a member without an LDAP user is board only too', async () => {
    selectRows = [{ id: 5, ldapUid: null, firstName: 'A', lastName: 'B' }]
    expect((await call('DELETE', '/api/members/5', 'lead')).status).toBe(403)
    expect((await call('POST', '/api/members/bulk-delete', 'lead', { ids: [5], confirmCount: 1 })).status).toBe(403)
    expect((await call('DELETE', '/api/members/5', 'boss')).status).not.toBe(403)
  })

  test('a plain uid gets past the guard', async () => {
    selectRows = [{ id: 5, ldapUid: null }]
    const res = await call('POST', '/api/members/5/link-ldap', 'lead', { ldapUid: 'anna' })
    expect(res.status).not.toBe(403)
  })
})

describe('member mail and the LDAP mail', () => {
  const row = { id: 5, ldapUid: 'boss', firstName: 'G', lastName: 'S', emailPrivate: 'a@example.org', membershipType: 'regular' }

  test('a non-board operator updates the member but not the LDAP mail, and is told', async () => {
    selectRows = [row]
    const res = await call('PUT', '/api/members/5', 'lead', { emailPrivate: 'new@example.org' })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { ldapMailSynced?: boolean }).ldapMailSynced).toBe(false)
    expect(modified).toEqual([])
  })

  test('the board still syncs the mail', async () => {
    selectRows = [row]
    const res = await call('PUT', '/api/members/5', 'boss', { emailPrivate: 'new@example.org' })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { ldapMailSynced?: boolean }).ldapMailSynced).toBeUndefined()
    expect(modified).toEqual([people['boss']?.dn])
  })

  test('the board does not move a mailbox account off its mail, and is told', async () => {
    selectRows = [row]
    people['boss'] = { ...people['boss']!, mailEnabled: 'TRUE' }
    const res = await call('PUT', '/api/members/5', 'boss', { emailPrivate: 'new@example.org' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ldapMailSynced?: boolean; ldapMailKept?: boolean }
    expect(body.ldapMailSynced).toBe(false)
    expect(body.ldapMailKept).toBe(true)
    expect(modified).toEqual([])
  })
})

describe('member record of an admin', () => {
  test('is saved without touching LDAP, and the operator is told', async () => {
    process.env['LDAP_PROTECTED_GROUPS'] = 'cn=admins,dc=example,dc=org'
    resetConfig()
    try {
      groups['cn=admins,dc=example,dc=org'] = ['anna']
      selectRows = [{ id: 1, ldapUid: 'anna', firstName: 'A', lastName: 'B', membershipNumber: '1', paymentMethod: 'transfer' }]
      const res = await call('PUT', '/api/members/1', 'boss', { firstName: 'Anna' })
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ ldapProtected: true })
      expect(modified).toEqual([])
    } finally {
      delete process.env['LDAP_PROTECTED_GROUPS']
      resetConfig()
    }
  })
})

describe('propose-ldap-links', () => {
  test('does not offer protected uids to a field leader', async () => {
    // every directory search finds the leader and board accounts as candidates
    const search = fakeClient.search
    fakeClient.search = async (dn: string, opts: { filter: string }): Promise<unknown> => {
      if (opts.filter.includes('memberuid')) return search(dn, opts)
      return {
        searchEntries: ['boss', 'anna'].map((uid) => ({
          dn: people[uid]?.dn, uid, mail: people[uid]?.mail, givenName: 'G', sn: 'S', cn: 'G S', objectClass: [],
        })),
      }
    }
    try {
      selectRows = [{ id: 1, ldapUid: null, firstName: 'G', lastName: 'S', emailPrivate: null, emailUniversity: null }]
      const asLeader = (await (await call('GET', '/api/members/propose-ldap-links', 'lead')).json()) as {
        proposals: { proposedUser: { uid: string } | null; alternativeMatches?: { uid: string }[] }[]
      }
      const offered = asLeader.proposals.flatMap((p) => [p.proposedUser?.uid, ...(p.alternativeMatches ?? []).map((a) => a.uid)])
      expect(offered).not.toContain('boss')
    } finally {
      fakeClient.search = search
    }
  })
})

describe('PUT /ldap/users/:uid/password', () => {
  const pw = { password: 'correct-horse-battery' }

  test('sets the password of a normal user (direct LDAP write without authentik)', async () => {
    const res = await call('PUT', '/api/ldap/users/anna/password', 'boss', pw)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ message: 'Password of anna set', via: 'ldap' })
    expect(modified).toEqual([people['anna'].dn])
  })

  test('a field leader sets no password', async () => {
    expect((await call('PUT', '/api/ldap/users/anna/password', 'lead', pw)).status).toBe(403)
    expect((await call('PUT', '/api/ldap/users/lead2/password', 'lead', pw)).status).toBe(403)
    expect((await call('PUT', '/api/ldap/users/boss/password', 'lead', pw)).status).toBe(403)
    expect((await call('PUT', '/api/ldap/users/svc/password', 'lead', pw)).status).toBe(403)
    expect(modified).toEqual([])
  })

  test('nobody, the board included, sets the password of a leader or board account', async () => {
    expect((await call('PUT', '/api/ldap/users/lead2/password', 'boss', pw)).status).toBe(403)
    expect((await call('PUT', '/api/ldap/users/boss/password', 'boss', pw)).status).toBe(403)
    expect((await call('PUT', '/api/ldap/users/LEAD2/password', 'boss', pw)).status).toBe(403)
    expect((await call('PUT', '/api/ldap/users/Boss/password', 'lead', pw)).status).toBe(403)
    expect(modified).toEqual([])
    expect((await call('PUT', '/api/ldap/users/anna/password', 'boss', pw)).status).toBe(200)
  })

  test('unknown user: 404', async () => {
    expect((await call('PUT', '/api/ldap/users/nobody/password', 'boss', pw)).status).toBe(404)
  })

  test('validation: too short, too long, control characters, missing', async () => {
    for (const body of [{ password: 'short' }, { password: 'x'.repeat(129) }, { password: 'abcdefghijkl\n' }, { password: 'abcdefghijkl\u0000m' }, {}]) {
      expect((await call('PUT', '/api/ldap/users/anna/password', 'lead', body)).status).toBe(400)
    }
    expect(modified).toEqual([])
  })

  test('without a login: 401', async () => {
    const res = await app.request('/api/ldap/users/anna/password', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(pw),
    })
    expect(res.status).toBe(401)
  })
})
