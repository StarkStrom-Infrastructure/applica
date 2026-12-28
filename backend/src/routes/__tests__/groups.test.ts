// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { Hono } from 'hono'
import { signToken } from '../../common/jwt'
import { flushAuditLog } from '../../services/auditLog'
import { managedGroupProblems } from '../../common/managedGroups'

/**
 * /groups: who may edit which group, and what is refused. LDAP (an in-memory
 * directory) and the database are stand-ins.
 */

const BASE = 'dc=example,dc=org'
const group = (cn: string): string => `cn=${cn},ou=group,${BASE}`
const personDn = (uid: string): string => `uid=${uid},ou=people,${BASE}`

const ENV: Record<string, string> = {
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: BASE,
  LDAP_PEOPLE_OU: 'ou=people',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: group('leaders'),
  LDAP_BOARD_DN: group('board'),
  LDAP_MEMBER_GROUP_DN: group('members'),
  LDAP_PROTECTED_GROUPS: group('infra-admins'),
  LDAP_MANAGED_GROUPS: `${group('Design')}|${group('design-leads')};${group('Events')}`,
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  TRUST_PROXY: 'true',
}
const UNSET = ['AUTHENTIK_URL', 'AUTHENTIK_TOKEN', 'AUTHENTIK_PROTECTED_GROUPS', 'LDAP_DEFAULT_GROUPS', 'LDAP_MEMBER_LIST_GROUPS', 'INSTRUCTION_CONFIRMER_GROUPS']
const previous = new Map([...Object.keys(ENV), ...UNSET].map((key) => [key, process.env[key]]))
function setEnv(overrides: Record<string, string> = {}): void {
  for (const key of UNSET) delete process.env[key]
  Object.assign(process.env, ENV, overrides)
  resetConfig()
}
setEnv()
const SECRET = ENV['JWT_SECRET']!

let groups: Record<string, string[]> = {}
let classes: Record<string, string[]> = {}
let missing: string[] = []
const people = ['boss', 'Lead', 'designlead', 'anna', 'bert', 'former', 'root']
let writes: Array<{ dn: string; operation: string; values: string[] }> = []
let modifyError: Error | undefined
let audits: Array<{ action: string; actorUid: string; details: unknown }> = []

const fakeClient = {
  search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
    if (missing.includes(dn)) throw Object.assign(new Error('no such object'), { name: 'NoSuchObjectError' })
    if (opts.filter === '(objectClass=*)') {
      return { searchEntries: groups[dn] ? [{ dn, memberUid: groups[dn], objectClass: classes[dn] ?? ['posixGroup', 'top'] }] : [] }
    }
    const member = /^\(memberuid=(.*)\)$/i.exec(opts.filter)?.[1]
    if (member !== undefined) return { searchEntries: (groups[dn] ?? []).includes(member) ? [{ dn }] : [] }
    const asked = [...opts.filter.matchAll(/\(uid=([^)]*)\)/g)].map((m) => m[1]!.toLowerCase())
    return {
      searchEntries: people
        .filter((uid) => asked.includes(uid.toLowerCase()))
        .map((uid) => ({ dn: personDn(uid), uid, cn: `Name of ${uid}`, mail: `${uid}@example.org`, objectClass: ['inetOrgPerson'] })),
    }
  },
  modify: async (dn: string, change: { operation: string; modification: { values: string[] } }): Promise<void> => {
    if (modifyError) throw modifyError
    const values = change.modification.values
    writes.push({ dn, operation: change.operation, values })
    groups[dn] = change.operation === 'add' ? [...(groups[dn] ?? []), ...values] : (groups[dn] ?? []).filter((u) => !values.includes(u))
  },
  unbind: async (): Promise<void> => undefined,
}

const { overrideLdap, ldapConfig } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => fakeClient as never,
  createLdapClient: async (): Promise<never> => {
    throw new Error('not in this test')
  },
  safeUnbind: async (): Promise<void> => undefined,
})
const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({
  insert: () => ({
    values: async (row: { action: string; actorUid: string; details: unknown }): Promise<void> => {
      audits.push(row)
    },
  }),
})
const { groups: routes } = await import('../index')
const app = new Hono().route('/', routes.app)

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  resetConfig()
})

beforeEach(() => {
  setEnv()
  writes = []
  audits = []
  modifyError = undefined
  classes = {}
  missing = []
  groups = {
    [group('leaders')]: ['Lead', 'designlead'],
    [group('board')]: ['boss'],
    [group('members')]: ['boss', 'Lead', 'designlead', 'anna', 'bert', 'root'],
    [group('infra-admins')]: ['root'],
    [group('design-leads')]: ['designlead'],
    [group('Design')]: ['bert'],
    [group('Events')]: ['anna', 'ghost'],
  }
})

let ip = 0
async function call(
  uid: string | null,
  method: string,
  path: string,
  body?: unknown,
  options: { role?: string; address?: string; cookie?: boolean } = {}
): Promise<Response> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-forwarded-for': options.address ?? `203.0.113.${(ip = (ip % 250) + 1)}`,
  }
  if (uid) {
    const token = await signToken({ sub: uid, ...(options.role ? { role: options.role } : {}) }, SECRET)
    if (options.cookie) headers['cookie'] = `jwtToken=${token}`
    else headers['authorization'] = `Bearer ${token}`
  }
  return app.request(path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) })
}
const add = (operator: string, name: string, uid: string): Promise<Response> => call(operator, 'POST', `/groups/${name}/members`, { uid })
const remove = (operator: string, name: string, uid: string): Promise<Response> => call(operator, 'DELETE', `/groups/${name}/members/${uid}`)
const names = async (res: Response): Promise<string[]> => ((await res.json()) as { groups: Array<{ name: string }> }).groups.map((g) => g.name)

describe('switched off', () => {
  test('is the default: nothing listed, nothing writable', async () => {
    setEnv({ LDAP_MANAGED_GROUPS: '' })
    expect(ldapConfig.managedGroups).toEqual([])
    expect(await (await call('boss', 'GET', '/groups')).json()).toEqual({ enabled: false, groups: [] })
    expect((await add('boss', 'Design', 'anna')).status).toBe(404)
    expect((await remove('boss', 'Design', 'bert')).status).toBe(404)
    expect((await call('boss', 'GET', '/groups/Design/members')).status).toBe(404)
    expect(writes).toEqual([])
  })
})

describe('who may see and edit what', () => {
  test('needs a bearer token of a portal user', async () => {
    expect((await call(null, 'GET', '/groups')).status).toBe(401)
    // A cookie is what another site could make the browser send
    expect((await call('boss', 'POST', '/groups/Design/members', { uid: 'anna' }, { cookie: true })).status).toBe(401)
    expect((await call('anna', 'GET', '/groups')).status).toBe(403)
    expect((await call('boss', 'GET', '/groups', undefined, { role: 'member' })).status).toBe(403)
    expect(writes).toEqual([])
  })

  test('the board sees every managed group, a manager only theirs, other leaders none', async () => {
    expect(await names(await call('boss', 'GET', '/groups'))).toEqual(['Design', 'Events'])
    expect(await names(await call('designlead', 'GET', '/groups'))).toEqual(['Design'])
    expect(await names(await call('Lead', 'GET', '/groups'))).toEqual([])
  })

  test('members with their names', async () => {
    const res = await call('designlead', 'GET', '/groups/design/members')
    expect(await res.json()).toEqual({ name: 'Design', members: [{ uid: 'bert', name: 'Name of bert' }] })
  })

  test('another group is refused and recorded', async () => {
    expect((await call('designlead', 'GET', '/groups/Events/members')).status).toBe(403)
    expect((await add('designlead', 'Events', 'bert')).status).toBe(403)
    expect((await remove('designlead', 'Events', 'anna')).status).toBe(403)
    expect((await add('Lead', 'Design', 'anna')).status).toBe(403)
    expect(writes).toEqual([])
    await flushAuditLog()
    expect(audits.map((a) => a.action)).toContain('ACCESS_DENIED')
  })

  test('a group that is not on the list does not exist here', async () => {
    for (const name of ['board', 'leaders', 'members', 'infra-admins', 'design-leads', 'nope']) {
      expect((await add('boss', name, 'anna')).status).toBe(404)
    }
    expect(writes).toEqual([])
  })
})

describe('changes', () => {
  test('add and remove are written to that group only and logged', async () => {
    expect(await (await add('designlead', 'Design', 'anna')).json()).toEqual({ changed: true })
    expect(await (await remove('designlead', 'Design', 'BERT')).json()).toEqual({ changed: true })
    expect(writes).toEqual([
      { dn: group('Design'), operation: 'add', values: ['anna'] },
      { dn: group('Design'), operation: 'delete', values: ['bert'] },
    ])
    await flushAuditLog()
    expect(audits.map((a) => [a.action, a.actorUid, a.details])).toEqual([
      ['LDAP_GROUP_MEMBER_ADDED', 'designlead', { group: 'Design', ldapUid: 'anna' }],
      ['LDAP_GROUP_MEMBER_REMOVED', 'designlead', { group: 'Design', ldapUid: 'bert' }],
    ])
  })

  test('nothing to do is no write and no log entry', async () => {
    expect(await (await add('boss', 'Design', 'Bert')).json()).toEqual({ changed: false })
    expect(await (await remove('boss', 'Design', 'anna')).json()).toEqual({ changed: false })
    await flushAuditLog()
    expect([writes, audits]).toEqual([[], []])
  })

  test('nobody adds themselves, the board included', async () => {
    expect((await add('boss', 'Design', 'boss')).status).toBe(403)
    expect((await add('designlead', 'Design', 'DESIGNLEAD')).status).toBe(403)
    expect(writes).toEqual([])
  })

  test('only current members, only people', async () => {
    expect((await add('boss', 'Design', 'former')).status).toBe(409)
    expect((await add('boss', 'Design', 'nobody')).status).toBe(404)
    expect((await add('boss', 'Design', '*)(uid=*')).status).toBe(404)
    expect((await add('boss', 'Design', '')).status).toBe(400)
    expect(writes).toEqual([])
  })

  test('leader and board accounts are changed by the board only', async () => {
    expect((await add('designlead', 'Design', 'Lead')).status).toBe(403)
    expect((await add('designlead', 'Design', 'boss')).status).toBe(403)
    groups[group('Design')] = ['boss']
    expect((await remove('designlead', 'Design', 'boss')).status).toBe(403)
    expect(writes).toEqual([])
    expect((await add('boss', 'Design', 'Lead')).status).toBe(200)
  })

  test('admin accounts are never changed, by nobody', async () => {
    expect((await add('boss', 'Design', 'root')).status).toBe(403)
    groups[group('Design')] = ['root']
    expect((await remove('boss', 'Design', 'root')).status).toBe(403)
    expect(writes).toEqual([])
  })

  test('an entry without a person account: board only', async () => {
    setEnv({ LDAP_MANAGED_GROUPS: `${group('Events')}|${group('design-leads')}` })
    expect((await remove('designlead', 'Events', 'ghost')).status).toBe(403)
    expect(writes).toEqual([])
    expect((await remove('boss', 'Events', 'ghost')).status).toBe(200)
  })

  test('authentik down: nothing is changed', async () => {
    setEnv({ AUTHENTIK_URL: 'https://auth.example.org', AUTHENTIK_TOKEN: 'unused' })
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (): Promise<never> => {
      throw new Error('unreachable')
    }) as unknown as typeof fetch
    try {
      expect((await add('boss', 'Design', 'anna')).status).toBe(503)
      expect((await remove('boss', 'Design', 'bert')).status).toBe(503)
    } finally {
      globalThis.fetch = realFetch
    }
    expect(writes).toEqual([])
    await flushAuditLog()
    expect(audits.map((a) => a.action)).toEqual(['LDAP_GROUP_CHANGE_FAILED', 'LDAP_GROUP_CHANGE_FAILED'])
  })

  test('no write right in the directory: said, logged as failed', async () => {
    modifyError = Object.assign(new Error('insufficient access'), { name: 'InsufficientAccessError' })
    expect((await add('boss', 'Design', 'anna')).status).toBe(502)
    await flushAuditLog()
    expect(audits.map((a) => a.action)).toEqual(['LDAP_GROUP_CHANGE_FAILED'])
  })

  test('writes are rate limited per address', async () => {
    const address = '198.51.100.7'
    const statuses: number[] = []
    for (let i = 0; i < 31; i++) {
      statuses.push((await call('boss', 'DELETE', '/groups/Design/members/nobody', undefined, { address })).status)
    }
    expect(statuses.filter((s) => s === 200)).toHaveLength(30)
    expect(statuses[30]).toBe(429)
  })
})

describe('audit of refusals and failures', () => {
  type Row = [string, string, { change: string; group?: string; ldapUid?: string; status: number }]
  const recorded = async (): Promise<Row[]> => {
    await flushAuditLog()
    return audits.map((a) => {
      const { change, group, ldapUid, status } = a.details as Row[2]
      return [a.action, a.actorUid, { change, group, ldapUid, status }]
    })
  }
  const row = (action: string, actor: string, change: string, ldapUid: string | undefined, status: number, name = 'Design'): Row => [
    action,
    actor,
    { change, group: name, ldapUid, status },
  ]

  test('protected accounts: every attempt is recorded once', async () => {
    await add('designlead', 'Design', 'boss')
    await add('boss', 'Design', 'root')
    groups[group('Design')] = ['boss']
    await remove('designlead', 'Design', 'boss')
    expect(await recorded()).toEqual([
      row('ACCESS_DENIED', 'designlead', 'add', 'boss', 403),
      row('ACCESS_DENIED', 'boss', 'add', 'root', 403),
      row('ACCESS_DENIED', 'designlead', 'remove', 'boss', 403),
    ])
  })

  test('self, foreign group and people without the portal', async () => {
    await add('boss', 'Design', 'boss')
    await call('designlead', 'GET', '/groups/Events/members')
    await add('anna', 'Design', 'bert')
    expect(await recorded()).toEqual([
      row('ACCESS_DENIED', 'boss', 'add', 'boss', 403),
      row('ACCESS_DENIED', 'designlead', 'read', undefined, 403, 'Events'),
      row('ACCESS_DENIED', 'anna', 'add', 'bert', 403),
    ])
  })

  test('not a member, unknown group, directory refuses', async () => {
    await add('boss', 'Design', 'former')
    await add('boss', 'nope', 'anna')
    modifyError = Object.assign(new Error('insufficient access'), { name: 'InsufficientAccessError' })
    await add('boss', 'Design', 'anna')
    await remove('boss', 'Design', 'bert')
    expect(await recorded()).toEqual([
      row('LDAP_GROUP_CHANGE_FAILED', 'boss', 'add', 'former', 409),
      row('LDAP_GROUP_CHANGE_FAILED', 'boss', 'add', 'anna', 404, 'nope'),
      row('LDAP_GROUP_CHANGE_FAILED', 'boss', 'add', 'anna', 502),
      row('LDAP_GROUP_CHANGE_FAILED', 'boss', 'remove', 'bert', 502),
    ])
  })
})

describe('the directory is not as configured', () => {
  test('a missing manager group hides only its own group', async () => {
    setEnv({ LDAP_MANAGED_GROUPS: `${group('Design')}|${group('gone')};${group('Events')}|${group('design-leads')}` })
    missing = [group('gone')]
    expect(await names(await call('designlead', 'GET', '/groups'))).toEqual(['Events'])
    expect(await names(await call('boss', 'GET', '/groups'))).toEqual(['Design', 'Events'])
    expect((await add('designlead', 'Design', 'anna')).status).toBe(403)
    expect((await add('designlead', 'Events', 'bert')).status).toBe(200)
  })

  test.each([
    ['groupOfNames', ['groupOfNames', 'top']],
    ['posixGroup that also lists DNs', ['posixGroup', 'groupOfNames']],
    ['no group at all', ['organizationalUnit']],
  ])('refuses a %s', async (_what, objectClass) => {
    classes[group('Design')] = objectClass
    expect((await call('boss', 'GET', '/groups/Design/members')).status).toBe(409)
    expect((await add('boss', 'Design', 'anna')).status).toBe(409)
    expect((await remove('boss', 'Design', 'bert')).status).toBe(409)
    expect(writes).toEqual([])
  })

  test('a listed group that does not exist', async () => {
    missing = [group('Design')]
    expect((await add('boss', 'Design', 'anna')).status).toBe(502)
    expect(writes).toEqual([])
  })
})

describe('start-up check of the list', () => {
  const problems = (value: string): string[] => managedGroupProblems({ ...ENV, LDAP_MANAGED_GROUPS: value, AUTHENTIK_PROTECTED_GROUPS: 'Web Operators' })

  test('accepts plain groups, and nothing configured', () => {
    expect(problems(ENV['LDAP_MANAGED_GROUPS']!)).toEqual([])
    expect(managedGroupProblems({})).toEqual([])
  })

  test.each([
    ['the leader group', group('leaders')],
    ['the board group', group('BOARD')],
    ['the member group', group('members')],
    ['a protected group', group('infra-admins')],
    ['a manager group', `${group('Design')}|${group('design-leads')};${group('design-leads')}`],
    ['an admin group by name', group('Web-Admins')],
    ['an authentik admin group', group('Web Operators')],
    ['a service group', `cn=team,ou=services,${BASE}`],
    ['a group outside the base', 'cn=x,ou=group,dc=other,dc=org'],
    ['no cn', `ou=group,${BASE}`],
    ['a second cn of the same name', `${group('Design')};cn=design,ou=more,${BASE}`],
  ])('refuses %s', (_what, value) => {
    expect(problems(value).length).toBeGreaterThan(0)
  })

  test('needs the board, member and protected groups', () => {
    expect(managedGroupProblems({ LDAP_BASE_DN: BASE, LDAP_MANAGED_GROUPS: group('Design') })).toHaveLength(3)
  })
})
