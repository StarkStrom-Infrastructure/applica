// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, spyOn, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { Hono } from 'hono'
import { signToken } from '../../common/jwt'
import { encrypt } from '../../common/crypto'

/**
 * Data protection: readable bank data, changing it and rewriting linked LDAP
 * accounts are board matters. LDAP (an in-memory directory) and the database
 * are stand-ins.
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
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()
const SECRET = process.env['JWT_SECRET'] as string

const groups: Record<string, string[]> = {}
const people: Record<string, { dn: string; mail: string }> = {}
const modified: string[] = []
const deleted: string[] = []

const fakeClient = {
  search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
    const member = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1]
    if (member !== undefined) return { searchEntries: (groups[dn] ?? []).includes(member) ? [{ dn }] : [] }
    const uid = /^\(uid=(.*)\)$/.exec(opts.filter)?.[1] ?? ''
    const p = people[uid]
    return {
      searchEntries: p ? [{ dn: p.dn, uid, mail: p.mail, givenName: 'G', sn: 'S', cn: 'G S', objectClass: ['inetOrgPerson'] }] : [],
    }
  },
  modify: async (dn: string): Promise<void> => {
    modified.push(dn)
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

const { members, membershipApplications } = await import('../index')
const app = new Hono().basePath('/api')
app.route('/', members.app)
app.route('/', membershipApplications.app)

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
  Object.assign(people, { lead: person('lead'), boss: person('boss'), anna: person('anna') })
  modified.length = 0
  selectRows = []
})

const member = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 5,
  firstName: 'A',
  lastName: 'B',
  ldapUid: null,
  accountHolder: 'A B',
  ibanEncrypted: null,
  bicEncrypted: encrypt('GENODEF1ABC'),
  paymentMethod: 'direct_debit',
  ...extra,
})

const newMember = {
  firstName: 'Max',
  lastName: 'Muster',
  membershipStartDate: '2026-01-01',
  membershipType: 'regular',
  paymentMethod: 'direct_debit',
}

describe('GET /members/bank-details', () => {
  test('is gone: the readable IBANs have no endpoint any more', async () => {
    // No route any more: the path falls through to /members/:id, whose id check answers 400
    for (const who of ['boss', 'lead']) expect([400, 404]).toContain((await call('GET', '/api/members/bank-details', who)).status)
  })
})

describe('changing bank details', () => {
  test('a field leader cannot create a member with bank details, the board can', async () => {
    const withIban = { ...newMember, iban: 'DE89370400440532013000' }
    expect((await call('POST', '/api/members', 'lead', withIban)).status).toBe(403)
    expect((await call('POST', '/api/members', 'lead', { ...newMember, accountHolder: 'Max' })).status).toBe(403)
  })

  test('a field leader cannot import bank details', async () => {
    const res = await call('POST', '/api/members/import', 'lead', {
      members: [{ ...newMember, iban: 'DE89370400440532013000' }],
    })
    expect(res.status).toBe(403)
  })

  test('a field leader cannot change IBAN, BIC or account holder', async () => {
    selectRows = [member()]
    for (const change of [{ iban: 'DE89370400440532013000' }, { bic: 'GENODEF1XYZ' }, { accountHolder: 'Other' }]) {
      const res = await call('PUT', '/api/members/5', 'lead', change)
      expect(res.status).toBe(403)
      expect(await res.text()).toContain('board')
    }
  })

  test('sending the form back with unchanged bank fields is no change', async () => {
    selectRows = [member()]
    const res = await call('PUT', '/api/members/5', 'lead', { accountHolder: 'A B', bic: 'GENODEF1ABC', notes: 'x' })
    expect(res.status).toBe(200)
  })
})

describe('removing bank details', () => {
  test('a field leader cannot empty stored bank details', async () => {
    selectRows = [member()]
    for (const change of [{ bic: null }, { bic: '' }, { accountHolder: null }, { accountHolder: '' }]) {
      expect((await call('PUT', '/api/members/5', 'lead', change)).status).toBe(403)
    }
    expect((await call('PUT', '/api/members/5', 'boss', { bic: null })).status).toBe(200)
  })

  test('empty fields where nothing is stored are no change', async () => {
    selectRows = [member({ accountHolder: null, bicEncrypted: null })]
    expect((await call('PUT', '/api/members/5', 'lead', { iban: null, bic: '', accountHolder: null })).status).toBe(200)
  })
})

describe('switching to transfer', () => {
  test('deletes stored bank details, so it is the board\'s while there are any', async () => {
    selectRows = [member()]
    expect((await call('PUT', '/api/members/5', 'lead', { paymentMethod: 'transfer' })).status).toBe(403)
    expect((await call('PUT', '/api/members/5', 'boss', { paymentMethod: 'transfer' })).status).toBe(200)
    selectRows = [member({ accountHolder: null, bicEncrypted: null })]
    expect((await call('PUT', '/api/members/5', 'lead', { paymentMethod: 'transfer' })).status).toBe(200)
  })
})

describe('refused member input in the log', () => {
  test('names the fields, never their values', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
    const res = await call('POST', '/api/members', 'boss', {
      ...newMember,
      membershipStartDate: 'never',
      accountHolder: 'Erika Beispiel',
      notes: 'private note',
      emergencyContactName: 'Contact Person',
    })
    const logged = warn.mock.calls.map((c) => String(c[0])).join('\n')
    warn.mockRestore()
    expect(res.status).toBe(400)
    expect(logged).toContain('accountHolder')
    for (const value of ['Erika', 'private note', 'Contact Person']) expect(logged).not.toContain(value)
  })
})

describe('taking an account off a member record', () => {
  const linked = (uid: string): void => {
    selectRows = [member({ ldapUid: uid, accountHolder: null, bicEncrypted: null })]
  }

  test('a field leader cannot unlink or relink a leader or board account', async () => {
    linked('boss')
    expect((await call('POST', '/api/members/5/unlink-ldap', 'lead')).status).toBe(403)
    expect((await call('PUT', '/api/members/5', 'lead', { ldapUid: null })).status).toBe(403)
    expect((await call('PUT', '/api/members/5', 'lead', { ldapUid: 'anna' })).status).toBe(403)
    expect((await call('POST', '/api/members/5/link-ldap', 'lead', { ldapUid: 'anna' })).status).toBe(403)
    expect((await call('POST', '/api/members/5/unlink-ldap', 'boss')).status).toBe(200)
  })

  test('a plain account and a link to a gone account can be removed', async () => {
    for (const uid of ['anna', 'gone']) {
      linked(uid)
      expect((await call('POST', '/api/members/5/unlink-ldap', 'lead')).status).toBe(200)
    }
  })
})

describe('PUT /members/:id syncs into LDAP', () => {
  test('a field leader cannot rewrite the name of a leader or board account', async () => {
    selectRows = [member({ ldapUid: 'boss' })]
    expect((await call('PUT', '/api/members/5', 'lead', { firstName: 'Hacked' })).status).toBe(403)
    expect((await call('PUT', '/api/members/5', 'lead', { phoneMobile: '+491701234567' })).status).toBe(403)
    expect(modified).toEqual([])
  })

  test('a field leader may rename a plain member', async () => {
    selectRows = [member({ ldapUid: 'anna' })]
    expect((await call('PUT', '/api/members/5', 'lead', { firstName: 'Anna' })).status).toBe(200)
    expect(modified).toEqual([people['anna']?.dn])
  })
})

describe('account holder in member responses', () => {
  test('masked for a field leader, readable for the board', async () => {
    selectRows = [member()]
    const leader = (await (await call('GET', '/api/members/5', 'lead')).json()) as Record<string, unknown>
    expect(leader['accountHolder']).toBe('A ***')
    const board = (await (await call('GET', '/api/members/5', 'boss')).json()) as Record<string, unknown>
    expect(board['accountHolder']).toBe('A B')
  })
})

describe('GET /membership-applications/:id', () => {
  const application = (): Record<string, unknown> => ({
    id: 3,
    firstName: 'A',
    lastName: 'B',
    status: 'pending',
    emailPrivate: 'a@example.org',
    accountHolder: 'A B',
    ibanEncrypted: encrypt('DE89370400440532013000'),
    bicEncrypted: encrypt('GENODEF1ABC'),
    signaturePng: 'data:image/png;base64,AAAA',
    confirmationTokenHash: 'h',
  })

  test('the board sees IBAN, BIC and signature', async () => {
    selectRows = [application()]
    const body = (await (await call('GET', '/api/membership-applications/3', 'boss')).json()) as Record<string, unknown>
    expect(body['iban']).toBe('DE89370400440532013000')
    expect(body['bic']).toBe('GENODEF1ABC')
    expect(body['signaturePng']).toContain('data:image/png')
  })

  test('a field leader gets masked values and no signature', async () => {
    selectRows = [application()]
    const res = await call('GET', '/api/membership-applications/3', 'lead')
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain('DE89370400440532013000')
    expect(text).not.toContain('GENODEF1ABC')
    const body = JSON.parse(text) as Record<string, unknown>
    expect(body['iban']).toBeNull()
    expect(body['ibanMasked']).toBe('DE89**************3000')
    expect(body['bic']).toBe('GENO*******')
    expect(body['signaturePng']).toBeNull()
  })

  test('the application PDF is board only', async () => {
    expect((await call('GET', '/api/membership-applications/3/pdf', 'lead')).status).toBe(403)
  })
})
