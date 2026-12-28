// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { Hono } from 'hono'
import { signToken } from '../../common/jwt'

/**
 * Member group clean-up: listing of exited/orphaned members and the batch
 * removal of memberUid. LDAP (in-memory) and the database are stand-ins.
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
  LDAP_MEMBER_GROUP_DN: 'cn=Mitglied,dc=example,dc=org',
  LDAP_MEMBER_GROUP_KEEP_UIDS: 'SvcAcct',
  LDAP_MEMBER_LIST_GROUPS: 'cn=list,dc=example,dc=org;cn=list2,dc=example,dc=org',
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
const MEMBER_DN = 'cn=Mitglied,dc=example,dc=org'
const LIST_DN = 'cn=list,dc=example,dc=org'
const LIST2_DN = 'cn=list2,dc=example,dc=org'
const failingDns = new Set<string>()

const groups: Record<string, string[]> = {}
const people: Record<string, { dn: string; mail: string }> = {}
const modifies: Array<{ dn: string; change: { operation: string; modification: { type: string; values: string[] } } }> = []

const fakeClient = {
  search: async (dn: string, opts: { filter: string; scope?: string }): Promise<unknown> => {
    const member = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1]
    if (member !== undefined) return { searchEntries: (groups[dn] ?? []).includes(member) ? [{ dn }] : [] }
    if (opts.scope === 'base') return { searchEntries: [{ dn, memberUid: groups[dn] ?? [] }] }
    const uid = /^\(uid=(.*)\)$/.exec(opts.filter)?.[1]
    const all = uid === '*' ? Object.keys(people) : uid ? [uid] : []
    return {
      searchEntries: all
        .filter((u) => people[u])
        .map((u) => ({ dn: people[u]?.dn, uid: u, mail: people[u]?.mail, givenName: 'G', sn: 'S', cn: 'G S', objectClass: ['inetOrgPerson'] })),
    }
  },
  modify: async (dn: string, change: never): Promise<void> => {
    if (failingDns.has(dn)) throw new Error('LDAP down')
    modifies.push({ dn, change })
    const c = change as { operation: string; modification: { values: string[] } }
    if (c.operation === 'add') {
      if ((groups[dn] ?? []).includes(c.modification.values[0] as string)) throw new Error('TypeOrValueExists')
      groups[dn] = [...(groups[dn] ?? []), ...c.modification.values]
    } else groups[dn] = (groups[dn] ?? []).filter((u) => !c.modification.values.includes(u))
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
  let only: string | null = null
  for (const method of ['from', 'limit', 'orderBy', 'set', 'returning', '$dynamic']) {
    query[method] = (): unknown => query
  }
  // where(lower(ldap_uid) = <param>): keep the rows of that uid, any other where keeps all rows
  query['where'] = (cond: { queryChunks?: unknown[] }): unknown => {
    const param = cond?.queryChunks?.find((chunk) => typeof chunk === 'string' || typeof (chunk as { value?: unknown })?.value === 'string')
    only = typeof param === 'string' ? param : ((param as { value?: string } | undefined)?.value ?? null)
    return query
  }
  query['then'] = (resolve: (rows: unknown[]) => unknown, reject: (err: unknown) => unknown): Promise<unknown> =>
    Promise.resolve(only === null ? selectRows : selectRows.filter((r) => String(r['ldapUid']).toLowerCase() === only)).then(resolve, reject)
  return query
}
const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({ select: chain, update: chain, insert: () => ({ values: async (): Promise<void> => undefined }), delete: chain, query: {} })

const { ldapUser } = await import('../index')
const app = new Hono().basePath('/api')
app.route('/', ldapUser.app)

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
        'x-forwarded-for': `203.0.113.${address % 250}`,
        'content-type': 'application/json',
        authorization: `Bearer ${await token(who)}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  )
}

const person = (uid: string): { dn: string; mail: string } => ({
  dn: `uid=${uid},ou=people,dc=example,dc=org`,
  mail: `${uid}@example.org`,
})

beforeEach(() => {
  for (const key of Object.keys(groups)) delete groups[key]
  for (const key of Object.keys(people)) delete people[key]
  groups['cn=leaders,dc=example,dc=org'] = ['lead', 'boss']
  groups['cn=board,dc=example,dc=org'] = ['boss']
  // active: in the group with an open membership; gone: ended; stray: no member row
  groups[MEMBER_DN] = ['active', 'gone', 'stray', 'Mixed', 'today', 'boss', 'lead', 'svcacct', 'ghost']
  for (const u of ['lead', 'boss', 'active', 'gone', 'stray', 'left', 'Mixed', 'today', 'svcacct']) people[u] = person(u)
  failingDns.clear()
  groups[LIST_DN] = ['gone', 'MIXED', 'other']
  groups[LIST2_DN] = ['gone']
  modifies.length = 0
  selectRows = [
    { ldapUid: 'active', endDate: null },
    { ldapUid: 'gone', endDate: '2020-01-31' },
    { ldapUid: 'left', endDate: '2020-01-31' }, // ended, but no longer in the group
    { ldapUid: 'mixed', endDate: '2020-01-31' }, // stored in lower case, memberUid in mixed case
    { ldapUid: 'today', endDate: new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }) },
  ]
})

const listUids = async (query: string, who = 'lead'): Promise<string[]> => {
  const res = (await (await call('GET', `/api/ldap/users?membership=${query}`, who)).json()) as { users: Array<{ uid: string }> }
  return res.users.map((u) => u.uid).sort()
}

describe('GET /ldap/users membership', () => {
  test('without the filter nothing is annotated', async () => {
    const res = (await (await call('GET', '/api/ldap/users', 'lead')).json()) as { users: Array<{ uid: string; membership?: string }> }
    expect(res.users.length).toBeGreaterThan(5)
    expect(res.users.some((u) => u.membership !== undefined)).toBe(false)
  })

  test('exited: end date before today, matched case-insensitively; today and NULL stay active', async () => {
    const res = (await (await call('GET', '/api/ldap/users?membership=exited', 'lead')).json()) as { users: Array<{ uid: string; membershipEndDate: string }> }
    expect(res.users.map((u) => u.uid).sort()).toEqual(['Mixed', 'gone'])
    expect(res.users.find((u) => u.uid === 'gone')?.membershipEndDate).toBe('2020-01-31')
  })

  test('orphan: no member row; board, leaders and the keep list never are', async () => {
    // boss and lead are board / leader, SvcAcct is kept, ghost has no account but is listed only with one
    expect(await listUids('orphan')).toEqual(['stray'])
  })
})

describe('POST /ldap/users/batch/remove-member-group', () => {
  const path = '/api/ldap/users/batch/remove-member-group'

  test('is board only', async () => {
    expect((await call('POST', path, 'lead', { uids: ['gone'] })).status).toBe(403)
    expect(modifies).toEqual([])
  })

  test('removes candidates from the member group only, with the stored memberUid spelling', async () => {
    const res = await call('POST', path, 'boss', { uids: ['gone', 'stray', 'mixed'] })
    expect(res.status).toBe(200)
    const memberMods = modifies.filter((m) => m.dn === MEMBER_DN)
    expect(memberMods.length).toBe(3)
    for (const m of memberMods) {
      expect(m.change.operation).toBe('delete')
      expect(m.change.modification.type).toBe('memberUid')
    }
    expect(memberMods.map((m) => m.change.modification.values[0]).sort()).toEqual(['Mixed', 'gone', 'stray'])
  })

  test('refuses active members, today, board, leader, kept and uids without account', async () => {
    const uids = ['active', 'today', 'boss', 'lead', 'svcacct', 'ghost']
    const res = await call('POST', path, 'boss', { uids })
    expect(res.status).toBe(207)
    const body = (await res.json()) as { successful: string[]; failed: Array<{ uid: string }> }
    expect(body.successful).toEqual([])
    expect(body.failed.map((f) => f.uid)).toEqual(uids)
    expect(modifies).toEqual([])
  })

  test('refuses when the member row changed after the candidate check', async () => {
    const original = selectRows
    let calls = 0
    // first query (candidate list) sees the ended member, the per-uid re-query sees it active again
    const firstRows = original
    selectRows = new Proxy(firstRows, {
      get(target, prop, receiver) {
        if (prop === 'filter') {
          calls += 1
          return (fn: (r: Record<string, unknown>) => boolean) => target.filter((r) => fn(r)).map((r) => ({ ...r, endDate: null }))
        }
        return Reflect.get(target, prop, receiver)
      },
    })
    const res = await call('POST', path, 'boss', { uids: ['gone'] })
    expect(calls).toBeGreaterThan(0)
    expect(res.status).toBe(207)
    expect(modifies).toEqual([])
  })

  test('uids out of the group are reported as alreadyRemoved, not counted, not audited', async () => {
    const res = await call('POST', path, 'boss', { uids: ['left', 'gone'] })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { successful: string[]; alreadyRemoved: string[]; removedCount: number }
    expect(body.alreadyRemoved).toEqual(['left'])
    expect(body.successful).toEqual(['gone'])
    expect(body.removedCount).toBe(1)
    expect(modifies.filter((m) => m.dn === MEMBER_DN).length).toBe(1)
  })

  test('writes an audit entry per removed uid', async () => {
    const { logger } = await import('../../common/logger')
    const calls: unknown[][] = []
    const original = logger.warn.bind(logger)
    ;(logger as { warn: unknown }).warn = (...args: unknown[]): void => {
      calls.push(args)
    }
    try {
      await call('POST', path, 'boss', { uids: ['gone', 'stray', 'left'] })
    } finally {
      ;(logger as { warn: unknown }).warn = original
    }
    const audits = calls.filter((a) => a[0] === 'AUDIT: LDAP user removed from member group').map((a) => a[1] as Record<string, unknown>)
    expect(audits.map((a) => a['ldapUid'])).toEqual(['gone', 'stray'])
    expect(audits.every((a) => a['operator'] === 'boss' && a['action'] === 'LDAP_USER_MEMBER_GROUP_REMOVED')).toBe(true)
  })
})

describe('member list groups', () => {
  const path = '/api/ldap/users/batch/remove-member-group'

  test('batch removal also removes the uid from every list group, case-insensitively, with the stored spelling', async () => {
    const res = await call('POST', path, 'boss', { uids: ['gone', 'mixed'] })
    expect(res.status).toBe(200)
    expect(groups[LIST_DN]).toEqual(['other'])
    expect(groups[LIST2_DN]).toEqual([])
    expect(modifies.filter((m) => m.dn === LIST_DN).map((m) => m.change.modification.values[0]).sort()).toEqual(['MIXED', 'gone'])
    expect(((await res.json()) as { listGroupFailures: number }).listGroupFailures).toBe(0)
  })

  test('a uid that is not in a list group counts as success', async () => {
    const res = await call('POST', path, 'boss', { uids: ['stray'] })
    expect(res.status).toBe(200)
    expect(modifies.filter((m) => m.dn !== MEMBER_DN)).toEqual([])
  })

  test('a failing list group does not undo or block the member group removal', async () => {
    failingDns.add(LIST_DN)
    const res = await call('POST', path, 'boss', { uids: ['gone'] })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { successful: string[]; failed: unknown[]; listGroupFailures: number }
    expect(body.successful).toEqual(['gone'])
    expect(body.failed).toEqual([])
    expect(body.listGroupFailures).toBe(1)
    expect(groups[MEMBER_DN]).not.toContain('gone')
    expect(groups[LIST2_DN]).toEqual([])
  })

  test('without LDAP_MEMBER_LIST_GROUPS only the member group is touched', async () => {
    const saved = process.env['LDAP_MEMBER_LIST_GROUPS']
    delete process.env['LDAP_MEMBER_LIST_GROUPS']
    resetConfig()
    try {
      const res = await call('POST', path, 'boss', { uids: ['gone'] })
      expect(res.status).toBe(200)
      expect(modifies.every((m) => m.dn === MEMBER_DN)).toBe(true)
      expect(groups[LIST_DN]).toContain('gone')
    } finally {
      process.env['LDAP_MEMBER_LIST_GROUPS'] = saved
      resetConfig()
    }
  })

  test('lockAccount removes the uid from the list groups, a list failure does not stop the lock', async () => {
    const { lockAccount } = await import('../../services/accountLifecycle')
    failingDns.add(LIST2_DN)
    expect(await lockAccount(fakeClient as never, 'gone', new Date())).toBe(true)
    expect(groups[MEMBER_DN]).not.toContain('gone')
    expect(groups[LIST_DN]).not.toContain('gone')
    expect(groups[LIST2_DN]).toContain('gone')
  })

  test('unlockAccount adds the uid back to member and list groups, already present is fine', async () => {
    const { unlockAccount } = await import('../../services/accountLifecycle')
    people['gone'] = person('gone')
    groups[MEMBER_DN] = ['active']
    groups[LIST_DN] = ['other']
    groups[LIST2_DN] = ['gone']
    const res = await unlockAccount('gone')
    expect(res.group).toBe(true)
    expect(groups[MEMBER_DN]).toContain('gone')
    expect(groups[LIST_DN]).toContain('gone')
    expect(groups[LIST2_DN]).toEqual(['gone'])
  })
})

describe('GET /ldap/users membership with an empty member group', () => {
  // Production case: the configured group exists but holds no memberUid (the members sit in another group)
  test('lists nothing and reports memberGroupSize 0, so the page can say why', async () => {
    groups[MEMBER_DN] = []
    const res = (await (await call('GET', '/api/ldap/users?membership=exited', 'lead')).json()) as { users: unknown[]; memberGroupSize?: number }
    expect(res.users).toEqual([])
    expect(res.memberGroupSize).toBe(0)
  })

  test('reports the group size with a filled group, and omits it without the filter', async () => {
    const filled = (await (await call('GET', '/api/ldap/users?membership=orphan', 'lead')).json()) as { memberGroupSize?: number }
    expect(filled.memberGroupSize).toBe(9)
    const plain = (await (await call('GET', '/api/ldap/users', 'lead')).json()) as { memberGroupSize?: number }
    expect(plain.memberGroupSize).toBeUndefined()
  })
})
