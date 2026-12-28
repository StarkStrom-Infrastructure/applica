// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { Attribute, Change } from 'ldapts'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { resetConfig } from '../../config'
import { signToken } from '../../common/jwt'

/**
 * The one exception to the admin protection: a signed-in admin may change name
 * and phone of their own entry. LDAP (an in-memory directory that applies the
 * changes) and the database are stand-ins.
 */

const BASE = 'dc=example,dc=org'
const PEOPLE = `ou=people,${BASE}`
const ADMINS = `cn=admins,ou=group,${BASE}`
const ADMIN_DNS = `cn=ldap-admins,ou=services,${BASE}`
const LEADERS = `cn=leaders,${BASE}`
const BOARD = `cn=board,${BASE}`
const MEMBERS = `cn=members,${BASE}`

const ENV = {
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: BASE,
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: LEADERS,
  LDAP_BOARD_DN: BOARD,
  LDAP_MEMBER_GROUP_DN: MEMBERS,
  LDAP_PROTECTED_GROUPS: `${ADMINS};${ADMIN_DNS}`,
  MEMBER_SELF_SERVICE: 'true',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  TRUST_PROXY: 'true',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
}
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]))
Object.assign(process.env, ENV)
resetConfig()
const SECRET = ENV.JWT_SECRET

const dnOf = (uid: string): string => `uid=${uid},${PEOPLE}`
type Entry = Record<string, string | string[]>
let directory: Record<string, Entry> = {}
/** every write that reached the directory: "<op> <dn> <attributes>" */
const writes: string[] = []

const attribute = (e: Entry, name: string): string[] => {
  const key = Object.keys(e).find((k) => k.toLowerCase() === name.toLowerCase())
  return key ? [e[key]!].flat() : []
}

const client = {
  search: async (dn: string, opts: { scope?: string; filter: string }): Promise<unknown> => {
    const member = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1]
    if (member !== undefined) return { searchEntries: attribute(directory[dn] ?? {}, 'memberUid').includes(member) ? [{ dn }] : [] }
    if (opts.filter === '(objectClass=*)') return { searchEntries: directory[dn] ? [{ dn, ...directory[dn] }] : [] }
    if (opts.filter.startsWith('(|(mail=')) return { searchEntries: [] }
    const uid = /^\(uid=(.*)\)$/.exec(opts.filter)?.[1]?.toLowerCase()
    return {
      searchEntries: Object.entries(directory)
        .filter(([, e]) => attribute(e, 'uid').some((v) => v.toLowerCase() === uid))
        .map(([d, e]) => ({ dn: d, ...e })),
    }
  },
  modify: async (dn: string, changes: Change | Change[]): Promise<void> => {
    const list = [changes].flat()
    writes.push(`modify ${dn} ${list.map((c) => c.modification.type).join(',')}`)
    for (const c of list) directory[dn]![c.modification.type] = c.modification.values as string[]
  },
  add: async (dn: string): Promise<void> => void writes.push(`add ${dn}`),
  del: async (dn: string): Promise<void> => void writes.push(`del ${dn}`),
  modifyDN: async (dn: string): Promise<void> => void writes.push(`modifyDN ${dn}`),
  exop: async (): Promise<void> => void writes.push('exop'),
  unbind: async (): Promise<void> => undefined,
}

const { overrideLdap, getLdapClient } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => client as never,
  createLdapClient: async (): Promise<never> => {
    throw new Error('not in this test')
  },
  safeUnbind: async (): Promise<void> => undefined,
})

let row: Record<string, unknown> = {}
function chain(): unknown {
  const query: Record<string, unknown> = {}
  for (const method of ['from', 'limit', 'orderBy', 'set', 'returning', 'where', '$dynamic', 'values']) {
    query[method] = (): unknown => query
  }
  query['then'] = (resolve: (rows: unknown[]) => unknown, reject: (err: unknown) => unknown): Promise<unknown> =>
    Promise.resolve([row]).then(resolve, reject)
  return query
}
const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({ select: chain, update: chain, insert: chain, delete: chain, query: {} })

const { modifyOwnEntry } = await import('../../services/protectedAccounts')
const { ldapUser, members, me } = await import('../index')
const app = new Hono().basePath('/api')
app.route('/', me.app)
app.route('/', ldapUser.app)
app.route('/', members.app)
// as in index.ts
app.onError((err, c) => (err instanceof HTTPException ? c.json({ message: err.message }, err.status) : c.json({ message: 'error' }, 500)))

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  resetConfig()
})

const person = (uid: string, over: Entry = {}): Entry => ({
  uid,
  mail: `${uid.toLowerCase()}@example.org`,
  givenName: 'G',
  sn: 'S',
  cn: 'G S',
  mobile: '+491700000000',
  objectClass: ['inetOrgPerson', 'PostfixBookMailAccount'],
  mailEnabled: 'TRUE',
  entryUUID: `uuid-${uid}`,
  ...over,
})

beforeEach(() => {
  writes.length = 0
  directory = {
    [ADMINS]: { memberUid: ['root1', 'Root3', 'adm'] },
    [ADMIN_DNS]: { member: [dnOf('root2')] },
    // root1 and root2 are board, lead is a field leader, all are members
    [LEADERS]: { memberUid: ['root1', 'root2', 'Root3', 'lead'] },
    [BOARD]: { memberUid: ['root1', 'root2', 'Root3'] },
    [MEMBERS]: { memberUid: ['root1', 'root2', 'lead'] },
    [dnOf('root1')]: person('root1'),
    [dnOf('root2')]: person('root2'),
    [dnOf('Root3')]: person('Root3'),
    [dnOf('lead')]: person('lead'),
    // an admin who is neither leader nor board: only the admin guard protects them
    [dnOf('adm')]: person('adm'),
    [dnOf('anna')]: person('anna'),
  }
  recordOf('root1')
})

/** The one member record the database knows, linked to `uid` */
function recordOf(uid: string, over: Record<string, unknown> = {}): void {
  row = {
    id: 1,
    ldapUid: uid,
    ldapEntryUuid: `uuid-${uid}`,
    firstName: 'G',
    lastName: 'S',
    emailPrivate: `${uid.toLowerCase()}@example.org`,
    emailUniversity: null,
    phoneMobile: '+491700000000',
    phoneLandline: null,
    membershipNumber: '1',
    paymentMethod: 'transfer',
    ...over,
  }
}

let address = 0
async function call(method: string, path: string, claims: Record<string, unknown>, body?: unknown): Promise<Response> {
  address += 1
  const token = await signToken({ name: 'P', exp: Math.floor(Date.now() / 1000) + 600, ...claims }, SECRET)
  return Promise.resolve(
    app.request(path, {
      method,
      headers: {
        'x-forwarded-for': `198.51.100.${address % 250}`,
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  )
}

/** What the edit form of the LDAP users page sends: every field, unchanged ones included */
const form = (uid: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  mail: `${uid.toLowerCase()}@example.org`,
  givenName: 'G',
  sn: 'S',
  mobile: '+491700000000',
  mailEnabled: true,
  ...over,
})

const replace = (type: string, value: string): Change =>
  new Change({ operation: 'replace', modification: new Attribute({ type, values: [value] }) })

const REFUSED = { status: 403 }

describe('an admin and their own entry', () => {
  for (const uid of ['root1', 'root2', 'Root3']) {
    test(`LDAP users page: ${uid} changes name and phone`, async () => {
      const res = await call('PUT', `/api/ldap/users/${uid}`, { sub: uid }, form(uid, { givenName: 'New', mobile: '+491711111111' }))
      expect(res.status).toBe(200)
      expect(directory[dnOf(uid)]).toMatchObject({ givenName: ['New'], mobile: ['+491711111111'], cn: ['New S'] })
      expect(writes).toHaveLength(1)
    })
  }

  test('member record: name and phone reach LDAP, the unchanged mail does not count', async () => {
    const res = await call('PUT', '/api/members/1', { sub: 'root1' }, {
      firstName: 'New',
      phoneMobile: '+491711111111',
      emailPrivate: 'root1@example.org',
    })
    expect(res.status).toBe(200)
    expect(await res.json()).not.toHaveProperty('ldapProtected')
    expect(directory[dnOf('root1')]).toMatchObject({ givenName: ['New'], mobile: ['+491711111111'] })
  })

  test('own data (also with a member token): the phone reaches LDAP', async () => {
    const res = await call('PATCH', '/api/me', { sub: 'root1', role: 'member' }, { phoneMobile: '+491711111111' })
    expect(res.status).toBe(200)
    expect(writes).toEqual([`modify ${dnOf('root1')} mobile`])
  })

  test('all lowercase spelling of the login counts, any other does not', async () => {
    const c = await getLdapClient()
    await modifyOwnEntry(c, 'root3', dnOf('Root3'), [replace('mobile', '1')])
    expect(writes).toHaveLength(1)
    for (const claim of ['ROOT3', 'Root3 ', ' root3', '']) {
      await expect(modifyOwnEntry(c, claim, dnOf('Root3'), [replace('mobile', '2')])).rejects.toMatchObject(REFUSED)
    }
    expect(writes).toHaveLength(1)
  })
})

describe('refused', () => {
  test('without a signed-in uid, and through a plain modify', async () => {
    const c = await getLdapClient()
    await expect(modifyOwnEntry(c, undefined, dnOf('root1'), [replace('mobile', '1')])).rejects.toMatchObject(REFUSED)
    await expect(c.modify(dnOf('root1'), replace('mobile', '1'))).rejects.toMatchObject(REFUSED)
    expect(writes).toEqual([])
  })

  test('a token without sub writes nothing', async () => {
    for (const sub of [undefined, '', ['root1']]) {
      const res = await call('PUT', '/api/ldap/users/root1', { sub }, form('root1', { givenName: 'New' }))
      expect(res.status).toBeGreaterThanOrEqual(400)
    }
    expect(writes).toEqual([])
  })

  test('another admin, on every page', async () => {
    const res = await call('PUT', '/api/ldap/users/root1', { sub: 'root2' }, form('root1', { givenName: 'New' }))
    expect(res.status).toBe(403)
    expect(await res.json()).not.toHaveProperty('refused')
    const record = await call('PUT', '/api/members/1', { sub: 'root2' }, { firstName: 'New' })
    expect(await record.json()).toMatchObject({ ldapProtected: true })
    expect(writes).toEqual([])
  })

  test("someone else's record linked to an admin's uid gives the editor nothing", async () => {
    recordOf('adm', { firstName: 'Other', lastName: 'Person' })
    const res = await call('PUT', '/api/members/1', { sub: 'lead' }, { firstName: 'New', phoneMobile: '+491711111111' })
    const body = await res.json()
    expect(body).toMatchObject({ ldapProtected: true })
    expect(body).not.toHaveProperty('ldapRefused')
    expect(writes).toEqual([])
  })

  test('two entries with the uid: nobody is that admin', async () => {
    directory[`cn=second,ou=services,${BASE}`] = { uid: 'root1' }
    const res = await call('PATCH', '/api/me', { sub: 'root1' }, { phoneMobile: '+491711111111' })
    expect(res.status).toBe(200)
    expect(writes).toEqual([])
  })

  for (const type of [
    'uid',
    'mail',
    'mailAlias',
    'mailEnabled',
    'userPassword',
    'objectClass',
    'memberOf',
    'uidNumber',
    'gidNumber',
    'homeDirectory',
    'loginShell',
    'member',
    'givenName;lang-de',
  ]) {
    test(`own entry: ${type} is not changed, and takes the rest of the write with it`, async () => {
      const c = await getLdapClient()
      const value = type === 'member' ? dnOf('root1') : 'x'
      await expect(modifyOwnEntry(c, 'root1', dnOf('root1'), [replace('mobile', '1'), replace(type, value)])).rejects.toMatchObject({
        ...REFUSED,
        refused: [type],
      })
      expect(writes).toEqual([])
    })
  }

  test('own entry: nothing but a modify, and no added or removed values beyond the phone', async () => {
    const c = await getLdapClient()
    const own = dnOf('root1')
    for (const operation of ['add', 'delete'] as const) {
      const change = new Change({ operation, modification: new Attribute({ type: 'sn', values: ['x'] }) })
      await expect(modifyOwnEntry(c, 'root1', own, [change])).rejects.toMatchObject(REFUSED)
    }
    await expect(c.del(own)).rejects.toMatchObject(REFUSED)
    await expect(c.add(own, { uid: 'root1' })).rejects.toMatchObject(REFUSED)
    await expect(c.modifyDN(own, 'uid=other')).rejects.toMatchObject(REFUSED)
    expect(writes).toEqual([])
  })

  test('a protected group is not anyone\'s own entry', async () => {
    directory[ADMIN_DNS] = { ...directory[ADMIN_DNS], uid: 'lead' }
    const c = await getLdapClient()
    await expect(modifyOwnEntry(c, 'lead', ADMIN_DNS, [replace('cn', 'x')])).rejects.toMatchObject(REFUSED)
    expect(writes).toEqual([])
  })

  test('LDAP users page: a new mail or mail switch refuses the whole save and names it', async () => {
    const mail = await call('PUT', '/api/ldap/users/root1', { sub: 'root1' }, form('root1', { givenName: 'New', mail: 'new@example.org', confirmMailboxMail: true }))
    expect(mail.status).toBe(403)
    expect(await mail.json()).toMatchObject({ refused: ['mail'] })
    const off = await call('PUT', '/api/ldap/users/root1', { sub: 'root1' }, form('root1', { mailEnabled: false }))
    expect(off.status).toBe(403)
    expect(writes).toEqual([])
  })

  test('member record: a mail that differs from LDAP keeps LDAP unchanged and is named', async () => {
    directory[dnOf('root1')] = person('root1', { mail: 'root1@private.test', mailEnabled: [], objectClass: ['inetOrgPerson'] })
    const res = await call('PUT', '/api/members/1', { sub: 'root1' }, { firstName: 'New', emailPrivate: 'new@example.org' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ldapProtected: true, ldapRefused: ['mail'] })
    expect(writes).toEqual([])
  })

  test('password, delete and batch delete of the own account', async () => {
    const password = await call('PUT', '/api/ldap/users/root1/password', { sub: 'root1' }, { password: 'long-enough-password' })
    expect(password.status).toBe(403)
    expect((await call('DELETE', '/api/ldap/users/root1', { sub: 'root1' })).status).toBe(403)
    const batch = await call('POST', '/api/ldap/users/batch/delete', { sub: 'root1' }, { uids: ['root1'] })
    expect(await batch.json()).toMatchObject({ successful: [] })
    expect(writes).toEqual([])
  })
})
