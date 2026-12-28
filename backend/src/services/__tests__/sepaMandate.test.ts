// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { Hono } from 'hono'
import { resetConfig } from '../../config'
import { signToken } from '../../common/jwt'

/**
 * SEPA mandate signature date: the rules (pure), accepting an application,
 * board create/edit with its audit entry, the validation, and the migration
 * backfill (needs TEST_DATABASE_URL, a throwaway PostgreSQL). Database and
 * LDAP are stand-ins; all data is synthetic.
 */
const TEST_DB = process.env['TEST_DATABASE_URL']
const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: TEST_DB ?? 'postgres://test@127.0.0.1:1/test',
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
  if (key === 'DATABASE_URL' && TEST_DB) process.env[key] = value
  else if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()
const SECRET = process.env['JWT_SECRET'] as string

type Row = Record<string, unknown>
const groups: Record<string, string[]> = {}
const fakeClient = {
  search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
    const member = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1]
    return { searchEntries: member !== undefined && (groups[dn] ?? []).includes(member) ? [{ dn }] : [] }
  },
  unbind: async (): Promise<void> => undefined,
}
const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => fakeClient as never,
  createLdapClient: async (): Promise<never> => fakeClient as never,
  safeUnbind: async (): Promise<void> => undefined,
})

let selectRows: Row[] = []
const inserts: Row[] = []
const updates: Row[] = []
function chain(): unknown {
  const q: Record<string, unknown> = {}
  for (const m of ['from', 'limit', 'orderBy', 'where', '$dynamic']) q[m] = (): unknown => q
  q['set'] = (v: Row): unknown => {
    updates.push(v)
    return q
  }
  q['returning'] = (): Promise<unknown> => Promise.resolve([{ ...selectRows[0], ...updates.at(-1) }])
  q['then'] = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown): Promise<unknown> => Promise.resolve(selectRows).then(res, rej)
  return q
}
const stub = {
  select: chain,
  update: chain,
  delete: chain,
  query: {},
  // Membership number lookup
  transaction: (): Promise<unknown> => Promise.resolve([]),
  insert: (): unknown => ({
    values: (v: Row): unknown => {
      inserts.push(v)
      const done = Promise.resolve([{ id: 42, firstName: 'A', lastName: 'B', membershipNumber: '5', ...v }])
      return { returning: (): unknown => done, then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => done.then(res, rej) }
    },
  }),
}
const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb(stub)

const mandate = await import('../sepaMandate')
const { createMember, updateMember } = await import('../memberService')
const { acceptApplication } = await import('../membershipApplicationService')
const { UpdateMember, InsertMember } = await import('../../models/member')
const { members: membersRoutes } = await import('../../routes/index')

const app = new Hono().basePath('/api')
app.route('/', membersRoutes.app)

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const stored = {
  id: 1, membershipNumber: '1', firstName: 'A', lastName: 'B', paymentMethod: 'direct_debit', ldapUid: null,
  membershipStartDate: '2024-04-01', sepaMandateSignedOn: '2024-04-01', sepaMandateDateSource: 'entry_date',
  ibanEncrypted: null, bicEncrypted: null,
}
const application = {
  id: 7, status: 'pending', firstName: 'A', lastName: 'B', birthDate: '2000-01-01', faculty: null, studentId: null,
  street: 's', houseNumber: '1', postalCode: '80000', city: 'M', phoneLandline: null, phoneMobile: null,
  emailUniversity: null, emailPrivate: 'a@example.org', emergencyContactName: null, emergencyContactPhone: null,
  signedPlace: 'M', signedAt: '2026-03-02', consentSepaAt: new Date('2026-03-01T10:00:00Z'), accountHolder: 'A B',
  ibanEncrypted: null, bicEncrypted: null, courseId: null, degree: null, semester: null, signaturePng: null,
  consentPublicationAt: null,
}

beforeEach(() => {
  selectRows = [stored]
  inserts.length = 0
  updates.length = 0
  groups['cn=leaders,dc=example,dc=org'] = ['lead', 'boss']
  groups['cn=board,dc=example,dc=org'] = ['boss']
})

describe('mandate rules', () => {
  test('a new member gets the entry date, a transfer payer none', () => {
    expect(mandate.initialMandate('direct_debit', '2025-10-01')).toEqual({ sepaMandateSignedOn: '2025-10-01', sepaMandateDateSource: 'entry_date' })
    expect(mandate.initialMandate('transfer', '2025-10-01')).toEqual({ sepaMandateSignedOn: null, sepaMandateDateSource: null })
    expect(mandate.initialMandate('direct_debit', '2025-10-01', { signedOn: '2025-09-20', source: 'board' })).toEqual({
      sepaMandateSignedOn: '2025-09-20',
      sepaMandateDateSource: 'board',
    })
  })

  test('validation: real day, not in the future, not before 2009-11-02', () => {
    const now = new Date('2026-11-13T12:00:00Z')
    expect(mandate.mandateDateProblem('2026-11-13', now)).toBeNull()
    expect(mandate.mandateDateProblem('2009-11-02', now)).toBeNull()
    expect(mandate.mandateDateProblem('2009-11-01', now)).toBe('tooOld')
    expect(mandate.mandateDateProblem('2026-11-20', now)).toBe('future')
    expect(mandate.mandateDateProblem('2026-02-31', now)).toBe('invalid')
    expect(mandate.mandateDateProblem('13.11.2026', now)).toBe('invalid')
  })

  test('the member schemas apply the validation', () => {
    expect(UpdateMember.safeParse({ sepaMandateSignedOn: '2001-01-01' }).success).toBe(false)
    expect(UpdateMember.safeParse({ sepaMandateSignedOn: '2999-01-01' }).success).toBe(false)
    expect(UpdateMember.safeParse({ sepaMandateSignedOn: '2024-05-01' }).success).toBe(true)
    expect(UpdateMember.safeParse({ sepaMandateSignedOn: null }).success).toBe(true)
    const create = { firstName: 'A', lastName: 'B', membershipStartDate: '2025-01-01' }
    expect(InsertMember.safeParse({ ...create, sepaMandateSignedOn: '2001-01-01' }).success).toBe(false)
    expect(InsertMember.safeParse({ ...create, sepaMandateSignedOn: '2024-12-31' }).success).toBe(true)
  })
})

describe('creating members', () => {
  test('accepting an application stores its SEPA consent day, source application', async () => {
    selectRows = [application]
    await acceptApplication(7, '2026-04-01', 'board')
    expect(inserts[0]).toMatchObject({ sepaMandateSignedOn: '2026-03-01', sepaMandateDateSource: 'application' })
  })

  test('without a consent timestamp the signing day is used', async () => {
    selectRows = [{ ...application, consentSepaAt: null }]
    await acceptApplication(7, '2026-04-01', 'board')
    expect(inserts[0]).toMatchObject({ sepaMandateSignedOn: '2026-03-02', sepaMandateDateSource: 'application' })
  })

  test('the board creating a member: entry date unless a date is given', async () => {
    const base = { firstName: 'A', lastName: 'B', membershipType: 'regular', paymentMethod: 'direct_debit', membershipStartDate: '2025-10-01' }
    await createMember(base as never)
    expect(inserts[0]).toMatchObject({ sepaMandateSignedOn: '2025-10-01', sepaMandateDateSource: 'entry_date' })
    await createMember({ ...base, sepaMandateSignedOn: '2025-09-15' } as never)
    expect(inserts[1]).toMatchObject({ sepaMandateSignedOn: '2025-09-15', sepaMandateDateSource: 'board' })
    await createMember({ ...base, paymentMethod: 'transfer' } as never)
    expect(inserts[2]).toMatchObject({ sepaMandateSignedOn: null, sepaMandateDateSource: null })
  })
})

describe('member country', () => {
  test('ISO alpha-2 upper case only', () => {
    for (const ok of ['DE', 'GB', 'FR', null]) expect(UpdateMember.safeParse({ country: ok }).success, String(ok)).toBe(true)
    for (const bad of ['de', 'DEU', 'D', '1A', '']) expect(UpdateMember.safeParse({ country: bad }).success, bad).toBe(false)
    expect(InsertMember.safeParse({ firstName: 'A', lastName: 'B', membershipStartDate: '2025-01-01', country: 'gb' }).success).toBe(false)
  })

  test('creating: given country kept, address without country means DE, no address none', async () => {
    const base = { firstName: 'A', lastName: 'B', membershipType: 'regular', paymentMethod: 'transfer', membershipStartDate: '2025-10-01' }
    await createMember({ ...base, city: 'Paris', country: 'FR' } as never)
    await createMember({ ...base, city: 'München' } as never)
    await createMember(base as never)
    expect(inserts.map((i) => i['country'])).toEqual(['FR', 'DE', null])
  })

  test('a board edit names country in the audit entry', async () => {
    const token = await signToken({ sub: 'boss', name: 'P', exp: Math.floor(Date.now() / 1000) + 600 }, SECRET)
    const res = await app.request('/api/members/1', {
      method: 'PUT',
      headers: { 'x-forwarded-for': '198.51.100.200', 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ country: 'GB' }),
    })
    expect(res.status).toBe(200)
    expect(updates[0]).toMatchObject({ country: 'GB' })
    await new Promise((r) => setTimeout(r, 10))
    expect(inserts.find((i) => i['action'] === 'MEMBER_UPDATED')?.['details']).toEqual({ changedFields: ['country'] })
  })
})

describe('editing members', () => {
  test('a changed date is stored with source board', async () => {
    await updateMember(1, { sepaMandateSignedOn: '2024-03-20' } as never)
    expect(updates[0]).toMatchObject({ sepaMandateSignedOn: '2024-03-20', sepaMandateDateSource: 'board' })
  })

  test('an unchanged date keeps its source', async () => {
    await updateMember(1, { sepaMandateSignedOn: '2024-04-01', firstName: 'C' } as never)
    expect(updates[0]).not.toHaveProperty('sepaMandateDateSource')
  })

  test('switching to transfer clears it, switching back derives it from the entry date', async () => {
    await updateMember(1, { paymentMethod: 'transfer' } as never)
    expect(updates[0]).toMatchObject({ sepaMandateSignedOn: null, sepaMandateDateSource: null })
    selectRows = [{ ...stored, paymentMethod: 'transfer', sepaMandateSignedOn: null, sepaMandateDateSource: null }]
    await updateMember(1, { paymentMethod: 'direct_debit' } as never)
    expect(updates[1]).toMatchObject({ sepaMandateSignedOn: '2024-04-01', sepaMandateDateSource: 'entry_date' })
  })

  test('a corrected entry date moves a date derived from it, not a corrected one', async () => {
    await updateMember(1, { membershipStartDate: '2024-03-15' } as never)
    expect(updates[0]).toMatchObject({ sepaMandateSignedOn: '2024-03-15' })
    selectRows = [{ ...stored, sepaMandateDateSource: 'board' }]
    await updateMember(1, { membershipStartDate: '2024-03-15' } as never)
    expect(updates[1]).not.toHaveProperty('sepaMandateSignedOn')
  })
})

describe('PUT /members/:id', () => {
  let n = 0
  async function put(who: string, body: unknown): Promise<Response> {
    n += 1
    const token = await signToken({ sub: who, name: 'P', exp: Math.floor(Date.now() / 1000) + 600 }, SECRET)
    return app.request('/api/members/1', {
      method: 'PUT',
      headers: { 'x-forwarded-for': `198.51.100.${n}`, 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
  }

  test('the board edit sets source board and the audit entry names the field only', async () => {
    const res = await put('boss', { sepaMandateSignedOn: '2024-03-20' })
    expect(res.status).toBe(200)
    expect(updates[0]).toMatchObject({ sepaMandateDateSource: 'board' })
    await new Promise((r) => setTimeout(r, 10))
    const audit = inserts.find((i) => i['action'] === 'MEMBER_UPDATED')
    expect(audit?.['details']).toEqual({ changedFields: ['sepaMandateSignedOn'] })
    expect(JSON.stringify(audit)).not.toContain('2024-03-20')
  })

  test('a field leader may not change it, but may send it back unchanged', async () => {
    expect((await put('lead', { sepaMandateSignedOn: '2024-03-20' })).status).toBe(403)
    expect(updates).toEqual([])
    expect((await put('lead', { sepaMandateSignedOn: '2024-04-01', firstName: 'C' })).status).toBe(200)
  })

  test('a date before SEPA existed is refused', async () => {
    expect((await put('boss', { sepaMandateSignedOn: '2001-01-01' })).status).toBe(400)
  })
})

describe.skipIf(!TEST_DB)('migrations 0024/0025 backfill (TEST_DATABASE_URL)', () => {
  test('application-linked, paper and transfer members', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const postgres = (await import('postgres')).default
    const db = postgres(TEST_DB as string, { onnotice: () => undefined })
    const dir = new URL('../../db/migrations/', import.meta.url)
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    const target = files.findIndex((f) => f.startsWith('0024_'))
    expect(target).toBeGreaterThan(0)
    const run = async (f: string): Promise<void> => {
      for (const stmt of readFileSync(new URL(f, dir), 'utf8').split('--> statement-breakpoint')) await db.unsafe(stmt)
    }
    try {
      await db.unsafe('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
      for (const f of files.slice(0, target)) await run(f)
      const member = (id: number, method: string, start: string, city: string | null = 'Musterstadt'): Promise<unknown> =>
        db.unsafe(
          `INSERT INTO members (id, first_name, last_name, membership_start_date, payment_method, city) VALUES (${id}, 'M${id}', 'T', '${start}', '${method}', ${city ? `'${city}'` : 'NULL'})`
        )
      const app = (id: number, memberId: number | null, status: string, consent: string | null, signed: string | null): Promise<unknown> =>
        db.unsafe(
          `INSERT INTO membership_applications (id, first_name, last_name, email_private, status, member_id, consent_sepa_at, signed_at)
           VALUES (${id}, 'A', 'T', 'a${id}@example.org', '${status}', ${memberId ?? 'NULL'}, ${consent ? `'${consent}'` : 'NULL'}, ${signed ? `'${signed}'` : 'NULL'})`
        )
      await member(1, 'direct_debit', '2026-03-10') // from an application: consent day wins over entry date
      await member(2, 'direct_debit', '2018-10-01', null) // paper member
      await member(3, 'transfer', '2020-10-01') // pays by transfer
      await member(4, 'direct_debit', '2026-05-05') // application without consent timestamp: signing day
      await member(5, 'transfer', '2026-02-02') // application, but pays by transfer now
      await app(1, 1, 'accepted', '2026-03-01 10:00:00', '2026-03-01')
      await app(2, 4, 'accepted', null, '2026-04-28')
      await app(3, 5, 'accepted', '2026-01-20 09:00:00', '2026-01-20')
      await run(files[target] as string)
      await run(files[target + 1] as string)
      const rows = await db.unsafe(`SELECT id, sepa_mandate_signed_on::text AS d, sepa_mandate_date_source AS s FROM members ORDER BY id`)
      expect(rows.map((r) => [r['id'], r['d'], r['s']])).toEqual([
        [1, '2026-03-01', 'application'],
        [2, '2018-10-01', 'entry_date'],
        [3, null, null],
        [4, '2026-04-28', 'application'],
        [5, null, null],
      ])
      // country: DE for members with an address, none without
      const countries = await db.unsafe(`SELECT id, country FROM members ORDER BY id`)
      expect(countries.map((r) => [r['id'], r['country']])).toEqual([[1, 'DE'], [2, null], [3, 'DE'], [4, 'DE'], [5, 'DE']])
    } finally {
      await db.end()
    }
  })
})

describe('berlinDay', () => {
  test('23:30 UTC on 31 Dec is 1 Jan in Berlin', () => {
    expect(mandate.berlinDay(new Date('2025-12-31T23:30:00Z'))).toBe('2026-01-01')
  })
  test('summer time and same-day cases', () => {
    expect(mandate.berlinDay(new Date('2026-06-30T22:30:00Z'))).toBe('2026-07-01')
    expect(mandate.berlinDay(new Date('2026-06-30T12:00:00Z'))).toBe('2026-06-30')
  })
})
