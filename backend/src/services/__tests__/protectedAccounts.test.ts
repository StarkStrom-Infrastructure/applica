// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { Attribute, Change, NoSuchObjectError } from 'ldapts'
import { ConfigError, loadConfig, resetConfig } from '../../config'

/**
 * Admin accounts and admin groups cannot be written, neither in LDAP nor in
 * authentik. LDAP is an in-memory directory, authentik a stubbed fetch.
 */

const ADMINS = 'cn=admins,ou=group,dc=example,dc=org'
const ADMIN_DNS = 'cn=ldap-admins,ou=services,dc=example,dc=org'
const MEMBER_GROUP = 'cn=member,ou=group,dc=example,dc=org'
const BASE_ENV = {
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  SMTP_FROM_NAME: 'Club',
  SMTP_FROM_EMAIL: 'club@example.org',
  SMTP_REPLY_TO: 'club@example.org',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
}
const ENV = {
  ...BASE_ENV,
  LDAP_PROTECTED_GROUPS: `${ADMINS}; ${ADMIN_DNS}`,
  AUTHENTIK_URL: 'https://idp.example.org',
  AUTHENTIK_TOKEN: 'token',
  AUTHENTIK_PROTECTED_GROUPS: 'authentik Admins;Infra Admins',
  AUTHENTIK_DELETE_USERS: 'true',
}
const saved = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]))
const setEnv = (env: Record<string, string | undefined>): void => {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  resetConfig()
}

const person = (uid: string): string => `uid=${uid},ou=people,dc=example,dc=org`

let directory: Record<string, Record<string, unknown>> = {}
let searchFails: string | null = null
const writes: string[] = []
const client = {
  search: async (dn: string, opts: { scope?: string; filter?: string }): Promise<unknown> => {
    if (searchFails === dn) throw new Error('Insufficient access')
    if (opts.scope === 'base') {
      const entry = directory[dn]
      if (!entry) throw new NoSuchObjectError('no such object')
      return { searchEntries: [{ dn, ...entry }] }
    }
    const address = /^\(\|\(mail=([^)]*)\)/.exec(opts.filter ?? '')?.[1]?.toLowerCase()
    if (address !== undefined) {
      const holds = (e: Record<string, unknown>): boolean => [e['mail'], e['mailAlias']].flat().some((v) => String(v).toLowerCase() === address)
      return { searchEntries: Object.entries(directory).filter(([, e]) => holds(e)).map(([d, e]) => ({ dn: d, ...e })) }
    }
    const uid = /\(uid=(.*)\)/.exec(opts.filter ?? '')?.[1]?.toLowerCase()
    const found = Object.entries(directory).find(([, e]) => String(e['uid']).toLowerCase() === uid)
    return { searchEntries: found ? [{ dn: found[0], ...found[1] }] : [] }
  },
  add: async (dn: string): Promise<void> => void writes.push(`add ${dn}`),
  modify: async (dn: string): Promise<void> => void writes.push(`modify ${dn}`),
  del: async (dn: string): Promise<void> => void writes.push(`del ${dn}`),
  modifyDN: async (dn: string): Promise<void> => void writes.push(`modifyDN ${dn}`),
  exop: async (): Promise<void> => void writes.push('exop'),
  unbind: async (): Promise<void> => undefined,
}

let akUsers: Array<Record<string, unknown>> = []
let akDown = false
const akWrites: Array<{ method: string; url: string; body: string }> = []
const fakeFetch = (async (input: unknown, init: RequestInit = {}) => {
  const url = String(input)
  if (akDown) throw new Error('down')
  if ((init.method ?? 'GET') === 'GET') {
    const name = new URL(url).searchParams.get('username')
    return Response.json({ results: akUsers.filter((u) => u['username'] === name) })
  }
  akWrites.push({ method: String(init.method), url, body: String(init.body ?? '') })
  return new Response(null, { status: 204 })
}) as unknown as typeof fetch
const realFetch = globalThis.fetch

setEnv(ENV)
const { overrideLdap, getLdapClient } = await import('../../ldap')
const restoreLdap = overrideLdap({ getLdapClient: async () => client as never, safeUnbind: async () => undefined })
const { isProtectedAccount } = await import('../protectedAccounts')
const { updateLdapUser, deleteLdapUser, deleteLdapUsersBatch, removeUidFromGroup, addUidToGroup, setUserPassword } =
  await import('../ldapUserService')
const { setAuthentikActive } = await import('../authentikLifecycle')
const { deleteAuthentikUser, setAuthentikPassword } = await import('../authentikUsers')
const { setLdapUserPassword } = await import('../ldapPassword')

const akUser = (username: string, groups: string[] = [], over: Record<string, unknown> = {}) => ({
  pk: 7,
  username,
  is_superuser: false,
  groups_obj: groups.map((name) => ({ name })),
  ...over,
})

beforeEach(() => {
  setEnv(ENV)
  globalThis.fetch = fakeFetch
  directory = {
    [ADMINS]: { memberUid: ['root1'] },
    [ADMIN_DNS]: { member: [person('root2')] },
    [MEMBER_GROUP]: { memberUid: ['root1', 'root2', 'anna'] },
    [person('root1')]: { uid: 'root1', mail: 'r1@example.org' },
    [person('root2')]: { uid: 'root2', mail: 'r2@example.org' },
    [person('local')]: { uid: 'local', mail: 'l@example.org' },
    [person('anna')]: { uid: 'anna', mail: 'a@example.org' },
  }
  searchFails = null
  akDown = false
  akUsers = [akUser('anna'), akUser('local', ['infra admins']), akUser('boss', [], { is_superuser: true })]
  writes.length = 0
  akWrites.length = 0
})

afterAll(() => {
  globalThis.fetch = realFetch
  restoreLdap()
  setEnv(saved)
})

const REFUSED = { status: 403 }
const UNCHECKED = { status: 503 }

describe('LDAP writes', () => {
  for (const uid of ['root1', 'ROOT1', 'root2', 'local']) {
    test(`no update, delete or password for the admin ${uid}`, async () => {
      const c = await getLdapClient()
      await expect(updateLdapUser(c, uid, { mail: 'evil@example.org' })).rejects.toMatchObject(REFUSED)
      await expect(deleteLdapUser(c, uid)).rejects.toMatchObject(REFUSED)
      await expect(setUserPassword(c, person(uid.toLowerCase()), 'x-password-x')).rejects.toMatchObject(REFUSED)
      expect(writes).toEqual([])
    })
  }

  test('a batch delete reports an admin as failed', async () => {
    setEnv({ AUTHENTIK_PROTECTED_GROUPS: undefined })
    const c = await getLdapClient()
    const result = await deleteLdapUsersBatch(c, ['root1']).catch((e) => e)
    expect(result.successful).toEqual([])
    expect(result.failed).toHaveLength(1)
    expect(writes).toEqual([])
  })

  test('admins cannot be removed from or added to any group', async () => {
    const c = await getLdapClient()
    await expect(removeUidFromGroup(c, MEMBER_GROUP, 'root1')).rejects.toMatchObject(REFUSED)
    await expect(addUidToGroup(c, MEMBER_GROUP, 'root2')).rejects.toMatchObject(REFUSED)
    expect(writes).toEqual([])
  })

  test('a protected group is never written, whatever the value', async () => {
    const c = await getLdapClient()
    await expect(addUidToGroup(c, ADMINS, 'anna')).rejects.toMatchObject(REFUSED)
    await expect(addUidToGroup(c, 'CN=admins, ou=group,dc=example,dc=org', 'anna')).rejects.toMatchObject(REFUSED)
    await expect(
      c.modify(ADMIN_DNS, new Change({ operation: 'add', modification: new Attribute({ type: 'member', values: [person('anna')] }) }))
    ).rejects.toMatchObject(REFUSED)
    await expect(c.del(ADMINS)).rejects.toMatchObject(REFUSED)
    expect(writes).toEqual([])
  })

  test('no second entry with an admin uid and no entry renamed to it', async () => {
    const c = await getLdapClient()
    await expect(c.add(person('x'), { uid: 'Root1', objectClass: ['inetOrgPerson'] })).rejects.toMatchObject(REFUSED)
    await expect(
      c.modify(person('anna'), new Change({ operation: 'replace', modification: new Attribute({ type: 'uid', values: ['root2'] }) }))
    ).rejects.toMatchObject(REFUSED)
    await expect(c.modifyDN(person('anna'), 'uid=root1')).rejects.toMatchObject(REFUSED)
    expect(writes).toEqual([])
  })

  test('ordinary accounts work as before', async () => {
    const c = await getLdapClient()
    await updateLdapUser(c, 'anna', { mail: 'new@example.org' })
    await setUserPassword(c, person('anna'), 'x-password-x')
    await removeUidFromGroup(c, MEMBER_GROUP, 'anna')
    await c.add(person('neu'), { uid: 'neu' })
    expect(writes).toEqual([`modify ${person('anna')}`, 'exop', `modify ${MEMBER_GROUP}`, `add ${person('neu')}`])
  })

  test('an unreadable or empty protected group refuses every write', async () => {
    const c = await getLdapClient()
    searchFails = ADMINS
    await expect(updateLdapUser(c, 'anna', { mail: 'n@example.org' })).rejects.toMatchObject(UNCHECKED)
    searchFails = null
    directory[ADMINS] = {}
    await expect(updateLdapUser(c, 'anna', { mail: 'n@example.org' })).rejects.toMatchObject(UNCHECKED)
    delete directory[ADMINS]
    await expect(updateLdapUser(c, 'anna', { mail: 'n@example.org' })).rejects.toMatchObject(UNCHECKED)
    await expect(isProtectedAccount(c, 'anna')).rejects.toMatchObject(UNCHECKED)
    expect(writes).toEqual([])
  })

  test('authentik down or without groups refuses the write', async () => {
    const c = await getLdapClient()
    akDown = true
    await expect(updateLdapUser(c, 'anna', { mail: 'n@example.org' })).rejects.toMatchObject(UNCHECKED)
    akDown = false
    akUsers = [akUser('anna', [], { groups_obj: undefined })]
    await expect(updateLdapUser(c, 'anna', { mail: 'n@example.org' })).rejects.toMatchObject(UNCHECKED)
    expect(writes).toEqual([])
  })

  test('nothing configured: no checks', async () => {
    setEnv({ LDAP_PROTECTED_GROUPS: undefined, AUTHENTIK_PROTECTED_GROUPS: undefined })
    const c = await getLdapClient()
    await updateLdapUser(c, 'root1', { mail: 'n@example.org' })
    expect(writes).toHaveLength(1)
  })
})

describe('gaps', () => {
  const replaceMail = (value: string): Change =>
    new Change({ operation: 'replace', modification: new Attribute({ type: 'mail', values: [value] }) })
  const addMember = (value: string): Change =>
    new Change({ operation: 'add', modification: new Attribute({ type: 'member', values: [value] }) })

  test('authentik superusers are protected in LDAP without any authentik group configured', async () => {
    setEnv({ AUTHENTIK_PROTECTED_GROUPS: undefined })
    directory[person('boss')] = { uid: 'boss', mail: 'b@example.org' }
    const c = await getLdapClient()
    await expect(updateLdapUser(c, 'boss', { mail: 'evil@example.org' })).rejects.toMatchObject(REFUSED)
    expect(writes).toEqual([])
  })

  test('an authentik admin with capitals in the username is found', async () => {
    akUsers.push(akUser('JBoss', [], { is_superuser: true }))
    directory[person('JBoss')] = { uid: 'JBoss', mail: 'j@example.org' }
    const c = await getLdapClient()
    await expect(c.del(person('JBoss'))).rejects.toMatchObject(REFUSED)
    expect(writes).toEqual([])
  })

  test('members of a group nested in a protected group are admins, and that group is not written', async () => {
    const nested = 'cn=ops,ou=services,dc=example,dc=org'
    directory[ADMIN_DNS] = { member: [person('root2'), nested] }
    directory[nested] = { member: [person('local'), ADMIN_DNS] }
    setEnv({ AUTHENTIK_PROTECTED_GROUPS: undefined })
    const c = await getLdapClient()
    await expect(c.del(person('local'))).rejects.toMatchObject(REFUSED)
    await expect(c.modify(nested, addMember(person('anna')))).rejects.toMatchObject(REFUSED)
    expect(writes).toEqual([])
  })

  test('a member DN whose entry cannot be seen still protects its uid', async () => {
    directory[ADMIN_DNS] = { member: ['uid=hidden,ou=secret,dc=example,dc=org'] }
    const c = await getLdapClient()
    await expect(addUidToGroup(c, MEMBER_GROUP, 'hidden')).rejects.toMatchObject(REFUSED)
    expect(writes).toEqual([])
  })

  test('no other account gets the mail address or alias of an admin', async () => {
    directory[person('root2')] = { uid: 'root2', mail: 'r2@example.org', mailAlias: ['board@example.org'] }
    const c = await getLdapClient()
    for (const address of ['R1@example.org', 'board@example.org']) {
      await expect(c.modify(person('anna'), replaceMail(address))).rejects.toMatchObject(REFUSED)
      await expect(c.add(person('neu'), { uid: 'neu', mail: address })).rejects.toMatchObject(REFUSED)
    }
    expect(writes).toEqual([])
  })

  test('an account that already shares an address with an admin can still be edited', async () => {
    directory[person('anna')] = { uid: 'anna', mail: 'r1@example.org' }
    const c = await getLdapClient()
    await c.modify(person('anna'), replaceMail('r1@example.org'))
    expect(writes).toHaveLength(1)
  })
})

describe('authentik writes', () => {
  const cfg = { baseUrl: 'https://idp.example.org', token: 'token' }

  for (const [name, username] of [['group member', 'local'], ['superuser', 'boss'], ['LDAP admin', 'root1']] as const) {
    test(`no deactivate, delete or password for a ${name}`, async () => {
      if (username === 'root1') akUsers.push(akUser('root1'))
      expect(await setAuthentikActive(username, false, fakeFetch)).toBe('forbidden')
      expect(await deleteAuthentikUser(username, fakeFetch)).toBe('forbidden')
      await expect(setAuthentikPassword(cfg, username, 'x-password-x', fakeFetch)).rejects.toMatchObject(REFUSED)
      expect(akWrites).toEqual([])
    })
  }

  test('the password route answers 403, and LDAP is not written either', async () => {
    const c = await getLdapClient()
    await expect(setLdapUserPassword(c, { uid: 'local', dn: person('local') }, 'x-password-x', { fetchFn: fakeFetch })).rejects.toMatchObject(REFUSED)
    expect(akWrites).toEqual([])
    expect(writes).toEqual([])
  })

  test('an ordinary user is changed, never with groups in the request', async () => {
    expect(await setAuthentikActive('anna', false, fakeFetch)).toBe('changed')
    expect(await setAuthentikPassword(cfg, 'anna', 'x-password-x', fakeFetch)).toBe('set')
    expect(await deleteAuthentikUser('anna', fakeFetch)).toBe('deleted')
    expect(akWrites.map((w) => w.method)).toEqual(['PATCH', 'POST', 'DELETE'])
    expect(akWrites[0]?.body).toBe('{"is_active":false}')
    expect(akWrites.every((w) => !w.body.includes('groups'))).toBe(true)
  })
})

describe('configuration', () => {
  const check = (env: Record<string, string>): string[] => {
    try {
      loadConfig(env)
      return []
    } catch (err) {
      return err instanceof ConfigError ? err.problems.map((p) => p.name) : [String(err)]
    }
  }

  test('a group Applica writes cannot be protected', () => {
    expect(check({ ...ENV, LDAP_MEMBER_GROUP_DN: 'CN=Admins,ou=group,dc=example,dc=org' })).toContain('LDAP_PROTECTED_GROUPS')
    expect(check({ ...ENV, LDAP_DEFAULT_GROUPS: ADMIN_DNS })).toContain('LDAP_PROTECTED_GROUPS')
  })

  test('authentik groups need authentik', () => {
    const { AUTHENTIK_URL: _u, AUTHENTIK_TOKEN: _t, AUTHENTIK_DELETE_USERS: _d, ...rest } = ENV
    expect(check(rest)).toContain('AUTHENTIK_PROTECTED_GROUPS')
  })
})
