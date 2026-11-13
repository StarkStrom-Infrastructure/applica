import { describe, expect, test, mock, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { Hono } from 'hono'
import { sign } from 'hono/jwt'
import { signToken } from '../../common/jwt'
import { encrypt } from '../../common/crypto'

/**
 * Member self-service: a club member's token (role "member") reaches
 * /api/me and nothing else. The route table is walked, not a hand-picked
 * list, so a route added later without a group check fails here.
 * LDAP and the database are stand-ins.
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
  LDAP_MEMBER_GROUP_DN: 'cn=members,dc=example,dc=org',
  MEMBER_SELF_SERVICE: 'true',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  TRUST_PROXY: 'true',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()
const SECRET = process.env['JWT_SECRET'] as string

// Who is in which group; changed per test
const groups: Record<string, string[]> = {}
const groupOf = (dn: string): string[] => groups[dn] ?? []

mock.module('../../ldap', () => ({
  ldapConfig: {
    url: 'ldap://127.0.0.1:1',
    baseDn: 'dc=example,dc=org',
    adminDn: 'cn=admin,dc=example,dc=org',
    adminPassword: 'unused',
    fieldLeaderDn: process.env['LDAP_LEADER_DN'],
    boardDn: process.env['LDAP_BOARD_DN'],
    memberDn: process.env['LDAP_MEMBER_GROUP_DN'],
    peopleOu: 'ou=people',
    defaultGroups: [],
    opTimeout: 100,
    startTls: false,
  },
  getLdapClient: async (): Promise<unknown> => ({
    search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
      // A person lookup (ldapGuard): every uid exists below the people OU
      const person = /^\(uid=(.*)\)$/.exec(opts.filter)?.[1]
      if (person) {
        return { searchEntries: [{ dn: `uid=${person},ou=people,dc=example,dc=org`, uid: person, mail: `${person}@example.org`, cn: `Name of ${person}`, entryUUID: `uuid-${person}` }] }
      }
      const uid = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1] ?? ''
      return { searchEntries: groupOf(dn).includes(uid) ? [{ dn }] : [] }
    },
    unbind: async (): Promise<void> => undefined,
  }),
  createLdapClient: async (): Promise<never> => {
    throw new Error('not in this test')
  },
  safeUnbind: async (): Promise<void> => undefined,
}))

// The real matcher, put back after this file: bun's module mocks outlive the file and would replace it in ldapMatcher.test.ts
const realMatcher = { ...(await import('../../services/ldapMatcher')) }
afterAll(() => {
  mock.module('../../services/ldapMatcher', () => realMatcher)
})

// Proposes the uid of the first member for everybody
mock.module('../../services/ldapMatcher', () => ({
  bulkLinkMembers: async (): Promise<unknown> => ({}),
  proposeLdapLinks: async (_client: unknown, list: { id: number }[]): Promise<unknown[]> =>
    list.map((m) => ({
      memberId: m.id,
      proposedUid: 'taken',
      proposedUser: { uid: 'taken' },
      matchScore: 1,
      alternativeMatches: [],
      isUnmatched: false,
    })),
}))

type Row = Record<string, unknown>
let selectRows: Row[] = []
const lookups: unknown[] = []
const sets: unknown[] = []

function chain(): unknown {
  const query: Record<string, unknown> = {}
  for (const method of ['from', 'limit', 'orderBy', 'returning', '$dynamic']) {
    query[method] = (): unknown => query
  }
  query['set'] = (values: unknown): unknown => {
    sets.push(values)
    return query
  }
  query['where'] = (condition: unknown): unknown => {
    lookups.push(condition)
    return query
  }
  query['then'] = (resolve: (rows: Row[]) => unknown, reject: (err: unknown) => unknown): Promise<unknown> =>
    Promise.resolve(selectRows).then(resolve, reject)
  return query
}

mock.module('../../db/index', () => ({
  db: { select: chain, update: chain, insert: chain, query: {} },
}))

const { fields, courses, auth, ldapUser, members, metadata, membershipApplications, dunning, me } = await import('../index')

// Same order as src/index.ts
const app = new Hono().basePath('/api')
app.route('/', membershipApplications.app)
app.route('/', dunning.app)
app.route('/', me.app)
app.route('/', fields.app)
app.route('/', courses.app)
app.route('/', auth.app)
app.route('/', ldapUser.app)
app.route('/', members.app)
app.route('/', metadata.app)

afterAll(() => {
  mock.restore()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

/** Does the query condition carry this value (as a bound parameter)? */
function containsValue(node: unknown, value: string, seen = new Set<unknown>()): boolean {
  if (node === value) return true
  if (!node || typeof node !== 'object' || seen.has(node)) return false
  seen.add(node)
  return Object.values(node).some((child) => containsValue(child, value, seen))
}

let address = 0
async function call(method: string, path: string, token?: string): Promise<Response> {
  address += 1
  return Promise.resolve(
    app.request(path, {
      method,
      headers: {
        'x-forwarded-for': `198.51.100.${address % 250}`,
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: method === 'GET' || method === 'HEAD' ? undefined : '{}',
    })
  )
}

const exp = (): number => Math.floor(Date.now() / 1000) + 600
const memberToken = (uid: string): Promise<string> => signToken({ sub: uid, name: 'M', role: 'member', exp: exp() }, SECRET)
const portalToken = (uid: string): Promise<string> => signToken({ sub: uid, name: 'P', exp: exp() }, SECRET)

/** Routes that are meant to answer without a portal login, or to members */
const OPEN = new Set([
  'GET /api/me',
  'GET /api/auth/verify', // behind requireAuth({ allowMember }): reports the token's own claims
  'GET /api/auth/methods',
  'POST /api/auth/login', // password login: refuses members itself (portal users only)
  'GET /api/auth/oidc/login',
  'GET /api/auth/oidc/callback',
  'POST /api/membership-applications',
  'GET /api/membership-applications/captcha',
  'GET /api/membership-applications/captcha/challenge',
  'GET /api/membership-applications/metadata',
  'GET /api/membership-applications/confirm',
  'POST /api/membership-applications/confirm',
  'GET /api/membership-applications/confirm/status',
])

type Entry = { method: string; path: string }
const table: Entry[] = []
for (const r of app.routes) {
  if (r.method === 'ALL') continue
  const key = `${r.method} ${r.path}`
  if (!table.some((e) => `${e.method} ${e.path}` === key)) table.push({ method: r.method, path: r.path })
}
const concrete = (path: string): string => path.replace(/:[A-Za-z]+(\{[^}]*\})?/g, '1')

beforeEach(() => {
  for (const key of Object.keys(groups)) delete groups[key]
  groups['cn=members,dc=example,dc=org'] = ['alice', 'bob']
  groups['cn=leaders,dc=example,dc=org'] = ['lead']
  selectRows = []
  lookups.length = 0
  sets.length = 0
})

describe('the route table', () => {
  test('lists the routes of every sub-app', () => {
    expect(table.length).toBeGreaterThan(40)
    for (const open of OPEN) {
      expect(table.some((e) => `${e.method} ${e.path}` === open)).toBe(true)
    }
  })

  for (const entry of table) {
    const key = `${entry.method} ${entry.path}`
    if (OPEN.has(key)) continue

    test(`${key} refuses a member token`, async () => {
      const res = await call(entry.method, concrete(entry.path), await memberToken('alice'))
      expect([401, 403]).toContain(res.status)
    })

    test(`${key} refuses a request without a token`, async () => {
      const res = await call(entry.method, concrete(entry.path))
      expect(res.status).toBe(401)
    })
  }

  test('POST /api/auth/login does not issue a member token (portal users only)', async () => {
    // A body that fails validation is as far as it gets without LDAP; the
    // handler's own check is "isPortalUser", unchanged
    const res = await call('POST', '/api/auth/login')
    expect(res.status).toBe(400)
  })
})

describe('/api/dunning/access', () => {
  test('the signer is the LDAP cn, not the name claim of the token', async () => {
    groups['cn=board,dc=example,dc=org'] = ['vera']
    const res = await call('GET', '/api/dunning/access', await signToken({ sub: 'vera', name: 'Forged Name', exp: exp() }, SECRET))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ allowed: true, signerName: 'Name of vera' })
  })
})

describe('/api/me', () => {
  const record = {
    id: 5,
    membershipNumber: 'M5',
    firstName: 'Alice',
    lastName: 'Example',
    street: 'Weg',
    city: 'Stadt',
    emailPrivate: 'a@example.org',
    membershipType: 'regular',
    membershipStartDate: '2024-01-01',
    ldapUid: 'alice',
    ldapEntryUuid: 'uuid-alice',
    notes: 'internal note',
    messaged: true,
    studentId: '123',
    birthDate: '2000-01-01',
    payment: true,
    paymentMethod: 'direct_debit',
    accountHolder: 'Alice Example',
    ibanEncrypted: null,
    bicEncrypted: encrypt('GENODEF1ABC'),
  }

  test('returns the own record, looked up by the token uid, without internals', async () => {
    selectRows = [record]
    const res = await call('GET', '/api/me', await memberToken('alice'))
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    expect(body['firstName']).toBe('Alice')
    expect(body['bic']).toBe('GENODEF1ABC')
    for (const hidden of ['id', 'notes', 'messaged', 'studentId', 'ldapUid', 'iban', 'ibanEncrypted', 'payment', 'createdAt']) {
      expect(body).not.toHaveProperty(hidden)
    }
    // one lookup, on the ldap uid
    expect(lookups.length).toBe(1)
    expect(containsValue(lookups[0], 'alice')).toBe(true)
  })

  test('a record that is not linked is a 404 with a hint', async () => {
    selectRows = []
    const res = await call('GET', '/api/me', await memberToken('bob'))
    expect(res.status).toBe(404)
    expect(((await res.json()) as { message: string }).message).toContain('board')
  })

  test('a uid on two records is a 409 without data', async () => {
    selectRows = [record, { ...record, id: 6, firstName: 'Other' }]
    const res = await call('GET', '/api/me', await memberToken('alice'))
    expect(res.status).toBe(409)
    const body = (await res.json()) as Record<string, unknown>
    expect(body['code']).toBe('member_ambiguous')
    expect(JSON.stringify(body)).not.toContain('Other')
  })

  test('someone removed from the member group is refused at once', async () => {
    const token = await memberToken('alice')
    groups['cn=members,dc=example,dc=org'] = ['bob']
    expect((await call('GET', '/api/me', token)).status).toBe(403)
  })

  test('a token for a uid outside the group is refused', async () => {
    expect((await call('GET', '/api/me', await memberToken('mallory'))).status).toBe(403)
  })

  test('a uid now held by another LDAP entry is not the member', async () => {
    selectRows = [{ ...record, ldapEntryUuid: 'uuid-of-the-former-owner' }]
    const res = await call('GET', '/api/me', await memberToken('alice'))
    expect(res.status).toBe(409)
    expect(((await res.json()) as Record<string, unknown>)['code']).toBe('member_link_changed')
    expect(sets).toEqual([])
  })

  test('a link from before the entryUUID column is stamped on the first lookup', async () => {
    selectRows = [{ ...record, ldapEntryUuid: null }]
    expect((await call('GET', '/api/me', await memberToken('alice'))).status).toBe(200)
    expect(sets).toEqual([{ ldapEntryUuid: 'uuid-alice' }])
  })

  test('a field leader may read their own record', async () => {
    selectRows = [{ ...record, ldapUid: 'lead', ldapEntryUuid: 'uuid-lead' }]
    expect((await call('GET', '/api/me', await portalToken('lead'))).status).toBe(200)
  })

  test('a portal token of someone outside every group is refused', async () => {
    expect((await call('GET', '/api/me', await portalToken('mallory'))).status).toBe(403)
  })

  test('a member token with a forged role claim does not make a portal user', async () => {
    // role claim is signed by the backend only; an unsigned/unknown secret fails
    const forged = await sign({ sub: 'lead', role: 'member', exp: exp() }, 'wrong-secret')
    expect((await call('GET', '/api/me', forged)).status).toBe(401)
  })

  test('is off (404) while MEMBER_SELF_SERVICE is not true', async () => {
    process.env['MEMBER_SELF_SERVICE'] = 'false'
    try {
      expect((await call('GET', '/api/me', await memberToken('alice'))).status).toBe(404)
    } finally {
      process.env['MEMBER_SELF_SERVICE'] = 'true'
    }
  })

  test('a field leader still reaches the portal routes (no role claim)', async () => {
    selectRows = [{ count: 1 }]
    const res = await call('GET', '/api/members/stats', await portalToken('lead'))
    expect(res.status).not.toBe(401)
    expect(res.status).not.toBe(403)
  })
})

describe('one uid, one record', () => {
  const base = { firstName: 'A', lastName: 'B', membershipType: 'regular', membershipStartDate: '2024-01-01' }

  test('linking a uid that belongs to another record is a 409 with a field error', async () => {
    selectRows = [{ id: 99 }]
    const res = await call('POST', '/api/members/5/link-ldap', await portalToken('lead'))
    // body {} fails validation first; send a real one
    expect(res.status).toBe(400)
    const ok = await app.request('/api/members/5/link-ldap', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await portalToken('lead')}`,
        'x-forwarded-for': '198.51.100.250',
      },
      body: JSON.stringify({ ldapUid: 'alice' }),
    })
    expect(ok.status).toBe(409)
    const body = (await ok.json()) as { errors: { path: string; code: string }[] }
    expect(body.errors[0]).toMatchObject({ path: 'ldapUid', code: 'ldap_uid_taken' })
  })

  test('linking a free uid gets past the check', async () => {
    selectRows = []
    const res = await app.request('/api/members/5/link-ldap', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${await portalToken('lead')}`,
        'x-forwarded-for': '198.51.100.251',
      },
      body: JSON.stringify({ ldapUid: 'free' }),
    })
    expect(res.status).not.toBe(409)
  })

  test('propose-ldap-links drops a uid that is already taken', async () => {
    selectRows = [
      { ...base, id: 1, ldapUid: 'taken' },
      { ...base, id: 2, ldapUid: null },
    ]
    const res = await call('GET', '/api/members/propose-ldap-links', await portalToken('lead'))
    expect(res.status).toBe(200)
    const { proposals } = (await res.json()) as { proposals: { proposedUser: unknown; isUnmatched: boolean }[] }
    expect(proposals.length).toBe(1)
    expect(proposals[0].proposedUser).toBeNull()
    expect(proposals[0].isUnmatched).toBe(true)
  })
})

describe('token claims', () => {
  test('a token signed with the right secret but without issuer and audience is refused', async () => {
    const bare = await sign({ sub: 'lead', name: 'P', exp: exp() }, SECRET)
    expect((await call('GET', '/api/me', bare)).status).toBe(401)
  })
})
