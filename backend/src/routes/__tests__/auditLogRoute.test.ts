import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { Hono } from 'hono'
import { signToken } from '../../common/jwt'
import { encrypt } from '../../common/crypto'

/**
 * The audit log endpoint is board only, and the entries written for a bank
 * details export and an IBAN change hold no personal values. LDAP (an
 * in-memory directory) and the database are stand-ins; the stand-in records
 * what is inserted into audit_log.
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
  for (const method of ['from', 'limit', 'orderBy', 'set', 'returning', 'where', '$dynamic', 'offset']) {
    query[method] = (): unknown => query
  }
  query['then'] = (resolve: (rows: unknown[]) => unknown, reject: (err: unknown) => unknown): Promise<unknown> =>
    Promise.resolve(selectRows).then(resolve, reject)
  return query
}
const { overrideDb } = await import('../../db/db')
const inserted: Record<string, unknown>[] = []
const insertStub = (): unknown => ({
  values: (v: Record<string, unknown>): Promise<void> => {
    inserted.push(v)
    return Promise.resolve()
  },
})
const restoreDb = overrideDb({ select: chain, update: chain, insert: insertStub, delete: chain, query: {} })

const { members, auditLog: auditRoutes } = await import('../index')
const { flushAuditLog } = await import('../../services/auditLog')
const app = new Hono().basePath('/api')
app.route('/', auditRoutes.app)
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


const IBAN = 'DE89370400440532013000'
const BIC = 'GENODEF1ABC'
const noPersonalValues = (rows: unknown[]): void => {
  const text = JSON.stringify(rows)
  for (const secret of [IBAN, BIC, 'A B', '@example.org']) expect(text).not.toContain(secret)
}

describe('GET /audit-log', () => {
  test('is board only: no token 401, member 403, field leader 403, board 200', async () => {
    expect((await app.request('/api/audit-log')).status).toBe(401)
    people['anna'] = person('anna')
    groups['cn=members,dc=example,dc=org'] = ['anna']
    expect((await call('GET', '/api/audit-log', 'lead')).status).toBe(403)
    expect((await call('GET', '/api/audit-log', 'anna')).status).toBe(403)
    selectRows = []
    expect((await call('GET', '/api/audit-log', 'boss')).status).toBe(200)
  })

  test('rejects an out-of-range limit', async () => {
    expect((await call('GET', '/api/audit-log?limit=1000', 'boss')).status).toBe(400)
  })

  test('rejects an unknown action, a huge offset and a broken date', async () => {
    expect((await call('GET', '/api/audit-log?action=DROP_TABLE', 'boss')).status).toBe(400)
    expect((await call('GET', '/api/audit-log?offset=100001', 'boss')).status).toBe(400)
    expect((await call('GET', '/api/audit-log?to=yesterday', 'boss')).status).toBe(400)
    expect((await call('GET', '/api/audit-log?action=MEMBER_UPDATED&to=2026-11-13', 'boss')).status).toBe(200)
  })

  test('reading it writes no audit entry', async () => {
    inserted.length = 0
    await call('GET', '/api/audit-log', 'boss')
    await flushAuditLog()
    expect(inserted).toHaveLength(0)
  })
})

describe('what the audit entries hold', () => {
  test('a bank details export: operator, member ids and a count, no bank data', async () => {
    selectRows = [member({ ibanEncrypted: encrypt(IBAN) })]
    inserted.length = 0
    expect((await call('GET', '/api/members/bank-details', 'boss')).status).toBe(200)
    await flushAuditLog()
    expect(inserted).toHaveLength(1)
    expect(inserted[0]).toMatchObject({
      action: 'BANK_DETAILS_EXPORTED',
      actorUid: 'boss',
      targetType: 'member',
      targetIds: [5],
      details: { memberCount: 1 },
    })
    noPersonalValues(inserted)
  })

  test('an IBAN change names the fields, not the values', async () => {
    selectRows = [member({ ibanEncrypted: encrypt(IBAN) })]
    inserted.length = 0
    const res = await call('PUT', '/api/members/5', 'boss', { iban: 'DE02120300000000202051', bic: 'BYLADEM1001' })
    expect(res.status).toBe(200)
    await flushAuditLog()
    const entry = inserted.find((e) => e['action'] === 'MEMBER_UPDATED')
    expect(entry).toMatchObject({ actorUid: 'boss', targetIds: [5], details: { changedFields: ['iban', 'bic'] } })
    noPersonalValues(inserted)
    expect(JSON.stringify(inserted)).not.toContain('DE02120300000000202051')
  })
})
