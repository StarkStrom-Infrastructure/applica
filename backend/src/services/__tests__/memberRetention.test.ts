// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { resetConfig } from '../../config'
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'

/**
 * Retention of former members, deleting a member with its application and
 * dunning cases, and the opt-in authentik user deletion. The database tests
 * need TEST_DATABASE_URL (a throwaway PostgreSQL); LDAP is an in-memory stand-in.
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
})) {
  if (key === 'DATABASE_URL' && TEST_DB) process.env[key] = value
  else if (process.env[key] === undefined) {
    process.env[key] = value
    resetConfig()
    setForThisFile.push(key)
  }
}
resetConfig()
afterAll(() => {
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const { authentikDeleteEnabled, deleteAuthentikUser } = await import('../authentikUsers')

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })

/** A fake authentik answering by "METHOD path-prefix" */
function fakeAuthentik(routes: Record<string, Response | Error>): { calls: string[]; fetchFn: typeof fetch } {
  const calls: string[] = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    const call = `${init.method ?? 'GET'} ${new URL(url).pathname}`
    calls.push(call)
    const hit = routes[call]
    if (hit instanceof Error) throw hit
    return hit ?? new Response('{}', { status: 404 })
  }) as unknown as typeof fetch
  return { calls, fetchFn }
}

describe('deleteAuthentikUser', () => {
  const KEYS = ['AUTHENTIK_URL', 'AUTHENTIK_TOKEN', 'AUTHENTIK_DELETE_USERS']
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  const setEnv = (values: Record<string, string>): void => {
    for (const k of KEYS) delete process.env[k]
    Object.assign(process.env, values)
    resetConfig()
  }
  const enabled = { AUTHENTIK_URL: 'https://idp.example.org', AUTHENTIK_TOKEN: 'not-a-real-token', AUTHENTIK_DELETE_USERS: 'true' }
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    resetConfig()
  })

  test('is off unless AUTHENTIK_DELETE_USERS=true and URL and token are set', async () => {
    setEnv({ ...enabled, AUTHENTIK_DELETE_USERS: 'false' })
    expect(authentikDeleteEnabled()).toBe(false)
    setEnv({})
    expect(authentikDeleteEnabled()).toBe(false)
    const { calls, fetchFn } = fakeAuthentik({})
    expect(await deleteAuthentikUser('max.muster', fetchFn)).toBe('disabled')
    expect(calls).toEqual([])
  })

  test('looks the user up by username and deletes it by pk', async () => {
    setEnv(enabled)
    const { calls, fetchFn } = fakeAuthentik({
      'GET /api/v3/core/users/': json({ results: [{ pk: 7, username: 'max.muster2' }, { pk: 9, username: 'Max.Muster' }] }),
      'DELETE /api/v3/core/users/9/': new Response(null, { status: 204 }),
    })
    expect(await deleteAuthentikUser('max.muster', fetchFn)).toBe('deleted')
    expect(calls).toEqual(['GET /api/v3/core/users/', 'DELETE /api/v3/core/users/9/'])
  })

  test('an unknown user is fine', async () => {
    setEnv(enabled)
    const { calls, fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': json({ results: [] }) })
    expect(await deleteAuthentikUser('nobody', fetchFn)).toBe('not_found')
    expect(calls.length).toBe(1)
  })

  test('403 (token lacks delete_user) is a warning, not an error', async () => {
    setEnv(enabled)
    const { fetchFn } = fakeAuthentik({
      'GET /api/v3/core/users/': json({ results: [{ pk: 9, username: 'max.muster' }] }),
      'DELETE /api/v3/core/users/9/': json({ detail: 'no' }, 403),
    })
    expect(await deleteAuthentikUser('max.muster', fetchFn)).toBe('forbidden')
  })

  test('an unreachable authentik never throws', async () => {
    setEnv(enabled)
    const { fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': new Error('connect ECONNREFUSED idp.example.org') })
    expect(await deleteAuthentikUser('max.muster', fetchFn)).toBe('error')
  })
})

const ldapPeople: Record<string, string> = {}
const ldapGroups: Record<string, string[]> = {}
const ldapDeleted: string[] = []
const ldapMailFlag = new Set<string>()
const fakeClient = {
  search: async (dn: string, opts: { filter: string; scope?: string }): Promise<unknown> => {
    if (opts.scope === 'base' && opts.filter === '(objectClass=*)') return { searchEntries: [{ dn, mailEnabled: ldapMailFlag.has(dn) ? 'TRUE' : undefined }] }
    const member = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1]
    if (member !== undefined) return { searchEntries: (ldapGroups[dn] ?? []).includes(member) ? [{ dn }] : [] }
    const uid = /^\(uid=(.*)\)$/.exec(opts.filter)?.[1] ?? ''
    const dn2 = ldapPeople[uid]
    return { searchEntries: dn2 ? [{ dn: dn2, uid, mail: `${uid}@example.org`, givenName: 'G', sn: 'S', cn: 'G S', objectClass: ['inetOrgPerson'] }] : [] }
  },
  del: async (dn: string): Promise<void> => {
    ldapDeleted.push(dn)
  },
  unbind: async (): Promise<void> => undefined,
}

describe.skipIf(!TEST_DB)('members in PostgreSQL (TEST_DATABASE_URL)', () => {
  const KEYS = ['AUTHENTIK_URL', 'AUTHENTIK_TOKEN', 'AUTHENTIK_DELETE_USERS']
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  let db: typeof import('../../db/index')['db']
  let schema: typeof import('../../db/schema')
  let sql: typeof import('drizzle-orm')['sql']
  let eq: typeof import('drizzle-orm')['eq']
  let retention: typeof import('../memberRetention')
  let memberService: typeof import('../memberService')
  let realFetch: typeof fetch
  let restoreLdap: () => void
  let restoreDb: () => void

  beforeAll(async () => {
    const { drizzle } = await import('drizzle-orm/postgres-js')
    const postgres = (await import('postgres')).default
    schema = await import('../../db/schema')
    db = drizzle(postgres(TEST_DB as string), { schema })
    restoreDb = (await import('../../db/db')).overrideDb(db)
    restoreLdap = (await import('../../ldap')).overrideLdap({
      getLdapClient: async (): Promise<never> => fakeClient as never,
      safeUnbind: async (): Promise<void> => undefined,
    })
    const orm = await import('drizzle-orm')
    sql = orm.sql
    eq = orm.eq
    await db.execute(sql.raw('DROP SCHEMA public CASCADE; CREATE SCHEMA public'))
    const dir = new URL('../../db/migrations/', import.meta.url)
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
      for (const stmt of readFileSync(new URL(f, dir), 'utf8').split('--> statement-breakpoint')) await db.execute(sql.raw(stmt))
    }
    retention = await import('../memberRetention')
    memberService = await import('../memberService')
    realFetch = globalThis.fetch
  })

  afterEach(async () => {
    globalThis.fetch = realFetch
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    resetConfig()
    ldapDeleted.length = 0
    for (const k of Object.keys(ldapPeople)) delete ldapPeople[k]
    for (const k of Object.keys(ldapGroups)) delete ldapGroups[k]
    await db.delete(schema.membershipApplications)
    await db.delete(schema.dunningCases)
    await db.delete(schema.members)
  })

  afterAll(() => {
    restoreLdap()
    restoreDb()
  })

  const yearsAgo = (years: number, extraDays = 0): string => {
    const d = new Date()
    d.setFullYear(d.getFullYear() - years)
    d.setDate(d.getDate() - extraDays)
    return d.toISOString().slice(0, 10)
  }
  const monthsAgo = (months: number): string => {
    const d = new Date()
    d.setMonth(d.getMonth() - months - 1)
    return d.toISOString().slice(0, 10)
  }

  async function addMember(extra: Record<string, unknown> = {}): Promise<number> {
    const [row] = await db
      .insert(schema.members)
      .values({
        firstName: 'Max',
        lastName: 'Muster',
        membershipNumber: `N${Math.random().toString(36).slice(2, 8)}`,
        membershipStartDate: '2015-01-01',
        street: 'Weg',
        houseNumber: '1',
        city: 'M',
        postalCode: '80000',
        phoneMobile: '+491701234567',
        birthDate: '2000-01-01',
        emailPrivate: 'max@example.org',
        emailUniversity: 'max@uni.example.org',
        ibanEncrypted: 'enc',
        bicEncrypted: 'enc',
        accountHolder: 'Max Muster',
        emergencyContactName: 'Mama',
        publicationConsentAt: new Date('2025-01-02T10:00:00Z'),
        studentId: '123',
        faculty: 'Inf',
        notes: 'note',
        payment: true,
        ...extra,
      })
      .returning({ id: schema.members.id })
    return row!.id
  }

  async function addDunning(memberId: number, status: 'open' | 'paid' = 'open'): Promise<void> {
    await db.insert(schema.dunningCases).values({
      memberId,
      semesters: ['WS 2023'],
      semesterFeeCents: 500,
      amountCents: 500,
      dueDate: '2026-01-01',
      recipientEmail: 'max@example.org',
      signerName: 'S',
      firstSentBy: 'S',
      firstDueDate: '2026-01-01',
      status,
    })
  }

  async function addApplication(memberId: number | null, status: 'accepted' | 'pending' = 'accepted', old = false): Promise<number> {
    const [row] = await db
      .insert(schema.membershipApplications)
      .values({
        firstName: 'Max',
        lastName: 'Muster',
        emailPrivate: 'max@example.org',
        street: 'Weg',
        ibanEncrypted: 'enc',
        accountHolder: 'Max Muster',
        signaturePng: 'data:image/png;base64,AAAA',
        consentPublicationAt: new Date('2025-01-02T10:00:00Z'),
        status,
        memberId,
        updatedAt: old ? new Date(Date.now() - 3 * 86_400_000) : new Date(),
      })
      .returning({ id: schema.membershipApplications.id })
    return row!.id
  }

  const count = async (table: typeof schema.members | typeof schema.membershipApplications | typeof schema.dunningCases): Promise<number> =>
    (await db.select().from(table)).length

  describe('retention', () => {
    test('does nothing unless configured', async () => {
      await addMember({ membershipEndDate: yearsAgo(20) })
      expect(await retention.runMemberRetention({ minimiseMonths: null, deleteYears: null, dryRun: false })).toBeNull()
      expect((await db.select().from(schema.members))[0]?.minimisedAt).toBeNull()
    })

    test('the config comes from the environment; 0 turns a period off', () => {
      process.env['RETENTION_MEMBER_MINIMISE_MONTHS'] = '14'
      resetConfig()
      process.env['RETENTION_MEMBER_DELETE_YEARS'] = '0'
      resetConfig()
      process.env['RETENTION_DRY_RUN'] = 'true'
      resetConfig()
      try {
        expect(retention.memberRetentionConfig()).toEqual({ minimiseMonths: 14, deleteYears: null, dryRun: true })
      } finally {
        delete process.env['RETENTION_MEMBER_MINIMISE_MONTHS']
        resetConfig()
        delete process.env['RETENTION_MEMBER_DELETE_YEARS']
        resetConfig()
        delete process.env['RETENTION_DRY_RUN']
        resetConfig()
      }
    })

    test('minimises former members, keeps the membership record', async () => {
      const old = await addMember({ membershipEndDate: monthsAgo(15), lastName: 'Old' })
      const recent = await addMember({ membershipEndDate: monthsAgo(3), lastName: 'Recent' })
      const active = await addMember({ lastName: 'Active' })
      await addDunning(old, 'paid')
      const appId = await addApplication(old)

      const result = await retention.runMemberRetention({ minimiseMonths: 14, deleteYears: null, dryRun: false })
      expect(result).toMatchObject({ minimised: 1, deleted: 0, dryRun: false })

      const rows = await db.select().from(schema.members)
      const byId = new Map(rows.map((r) => [r.id, r]))
      const m = byId.get(old)!
      expect(m.minimisedAt).not.toBeNull()
      for (const key of ['ibanEncrypted', 'bicEncrypted', 'accountHolder', 'street', 'houseNumber', 'postalCode', 'city', 'phoneMobile', 'birthDate', 'emergencyContactName', 'studentId', 'faculty', 'notes', 'emailPrivate', 'emailUniversity'] as const) {
        expect(m[key]).toBeNull()
      }
      expect([m.firstName, m.lastName, m.membershipStartDate, m.membershipEndDate !== null, m.payment]).toEqual(['Max', 'Old', '2015-01-01', true, true])
      expect(m.membershipNumber).not.toBeNull()
      // proof of consent for photos that may stay published: kept
      expect(m.publicationConsentAt).toEqual(new Date('2025-01-02T10:00:00Z'))
      expect(byId.get(recent)!.minimisedAt).toBeNull()
      expect(byId.get(recent)!.ibanEncrypted).not.toBeNull()
      expect(byId.get(active)!.minimisedAt).toBeNull()

      // dunning case kept, application stripped of bank data, signature and address
      expect(await count(schema.dunningCases)).toBe(1)
      const [app] = await db.select().from(schema.membershipApplications).where(eq(schema.membershipApplications.id, appId))
      expect(app).toMatchObject({ ibanEncrypted: null, accountHolder: null, signaturePng: null, street: null, firstName: 'Max' })
      expect(app!.consentPublicationAt).toEqual(new Date('2025-01-02T10:00:00Z'))

      // second run: nothing left to do
      expect((await retention.runMemberRetention({ minimiseMonths: 14, deleteYears: null, dryRun: false }))?.minimised).toBe(0)
    })

    test('an open dunning case blocks minimising until it is closed', async () => {
      const id = await addMember({ membershipEndDate: monthsAgo(20) })
      await addDunning(id, 'open')
      expect((await retention.runMemberRetention({ minimiseMonths: 14, deleteYears: null, dryRun: false }))?.minimised).toBe(0)
      await db.update(schema.dunningCases).set({ status: 'paid' })
      expect((await retention.runMemberRetention({ minimiseMonths: 14, deleteYears: null, dryRun: false }))?.minimised).toBe(1)
    })

    test('dry run only counts', async () => {
      await addMember({ membershipEndDate: monthsAgo(20) })
      await addApplication(null, 'accepted', true)
      const result = await retention.runMemberRetention({ minimiseMonths: 14, deleteYears: 10, dryRun: true })
      expect(result).toMatchObject({ minimised: 1, orphanApplications: 1, dryRun: true })
      const [m] = await db.select().from(schema.members)
      expect(m?.minimisedAt).toBeNull()
      expect(m?.ibanEncrypted).not.toBeNull()
      expect(await count(schema.membershipApplications)).toBe(1)
    })

    test('deletes only minimised members past the delete age, with application, closed dunning cases and LDAP user', async () => {
      ldapPeople['gone'] = 'uid=gone,ou=people,dc=example,dc=org'
      const gone = await addMember({ membershipEndDate: yearsAgo(11), minimisedAt: new Date(), ldapUid: 'gone' })
      const notMinimised = await addMember({ membershipEndDate: yearsAgo(11) })
      const tooRecent = await addMember({ membershipEndDate: yearsAgo(5), minimisedAt: new Date() })
      const blocked = await addMember({ membershipEndDate: yearsAgo(11), minimisedAt: new Date() })
      await addDunning(blocked, 'open')
      await addDunning(gone, 'paid')
      await addApplication(gone)

      const result = await retention.runMemberRetention({ minimiseMonths: null, deleteYears: 10, dryRun: false })
      expect(result).toMatchObject({ deleted: 1, skipped: 0 })

      const ids = (await db.select({ id: schema.members.id }).from(schema.members)).map((r) => r.id).sort()
      expect(ids).toEqual([notMinimised, tooRecent, blocked].sort())
      expect(await count(schema.membershipApplications)).toBe(0)
      expect(await count(schema.dunningCases)).toBe(1)
      expect(ldapDeleted).toEqual(['uid=gone,ou=people,dc=example,dc=org'])
    })

    test.each([false, true])('keeps a member whose account has a mailbox, with account and record (dry run %p)', async (dryRun) => {
      const dn = 'uid=boxed,ou=people,dc=example,dc=org'
      ldapPeople['boxed'] = dn
      ldapMailFlag.add(dn)
      await addMember({ membershipEndDate: yearsAgo(11), minimisedAt: new Date(), ldapUid: 'boxed' })
      const result = await retention.runMemberRetention({ minimiseMonths: null, deleteYears: 10, dryRun })
      expect(result).toMatchObject({ deleted: 0, skipped: 0, mailboxAccounts: 1 })
      expect(ldapDeleted).not.toContain(dn)
      expect(await count(schema.members)).toBe(1)
    })

    test('never deletes a leader or board account along with its member', async () => {
      ldapPeople['boss'] = 'uid=boss,ou=people,dc=example,dc=org'
      ldapGroups['cn=board,dc=example,dc=org'] = ['boss']
      await addMember({ membershipEndDate: yearsAgo(11), minimisedAt: new Date(), ldapUid: 'boss' })
      const result = await retention.runMemberRetention({ minimiseMonths: null, deleteYears: 10, dryRun: false })
      expect(result).toMatchObject({ deleted: 0, skipped: 1 })
      expect(ldapDeleted).toEqual([])
      expect(await count(schema.members)).toBe(1)
    })

    test('removes orphaned accepted applications, but not fresh or pending ones', async () => {
      await addApplication(null, 'accepted', true)
      await addApplication(null, 'accepted', false)
      await addApplication(null, 'pending', true)
      const result = await retention.runMemberRetention({ minimiseMonths: 14, deleteYears: null, dryRun: false })
      expect(result?.orphanApplications).toBe(1)
      expect(await count(schema.membershipApplications)).toBe(2)
    })
  })

  describe('deleteMember', () => {
    test('deletes the accepted application and closed dunning cases with the member', async () => {
      const id = await addMember()
      const other = await addMember()
      await addApplication(id)
      const keep = await addApplication(other)
      await addDunning(id, 'paid')

      await memberService.deleteMember(id)

      expect(await count(schema.members)).toBe(1)
      expect((await db.select().from(schema.membershipApplications)).map((a) => a.id)).toEqual([keep])
      expect(await count(schema.dunningCases)).toBe(0)
    })

    test('refuses with 409 while a dunning case is open, and changes nothing', async () => {
      ldapPeople['max'] = 'uid=max,ou=people,dc=example,dc=org'
      const id = await addMember({ ldapUid: 'max' })
      await addApplication(id)
      await addDunning(id, 'open')

      await expect(memberService.deleteMember(id)).rejects.toMatchObject({ status: 409 })

      expect(await count(schema.members)).toBe(1)
      expect(await count(schema.membershipApplications)).toBe(1)
      expect(await count(schema.dunningCases)).toBe(1)
      expect(ldapDeleted).toEqual([])
    })

    test('the foreign key itself refuses a delete behind the service back', async () => {
      const id = await addMember()
      await addDunning(id, 'open')
      const err = await db.delete(schema.members).where(eq(schema.members.id, id)).then(() => null, (e: unknown) => e)
      // 23001 (restrict) or 23503 (foreign key), depending on the PostgreSQL version; the service maps both to 409
    expect(['23001', '23503'].includes(memberService.pgErrorCode(err) ?? '')).toBe(true)
      expect(await count(schema.dunningCases)).toBe(1)
    })

    test('a case opened between the check and the delete still ends in 409', async () => {
      const id = await addMember()
      await addApplication(id)
      // the check passes (no open case yet); the FK refuses the delete
      const select = db.select.bind(db)
      const noCase = (): unknown => ({ from: () => ({ where: () => ({ limit: async (): Promise<never[]> => [] }) }) })
      const spy = spyOn(db, 'select').mockImplementationOnce(select as never).mockImplementationOnce(noCase as never)
      await addDunning(id, 'open')
      await expect(memberService.deleteMember(id)).rejects.toMatchObject({ status: 409 })
      spy.mockRestore()
      expect(await count(schema.members)).toBe(1)
      expect(await count(schema.membershipApplications)).toBe(1)
    })

    test('also deletes the authentik user when enabled, and survives a refusal', async () => {
      process.env['AUTHENTIK_URL'] = 'https://idp.example.org'
      resetConfig()
      process.env['AUTHENTIK_TOKEN'] = 'not-a-real-token'
      resetConfig()
      process.env['AUTHENTIK_DELETE_USERS'] = 'true'
      resetConfig()
      const calls: string[] = []
      globalThis.fetch = (async (url: string, init: RequestInit) => {
        calls.push(`${init.method ?? 'GET'} ${new URL(url).pathname}`)
        return init.method === 'DELETE' ? json({}, 403) : json({ results: [{ pk: 4, username: 'max' }] })
      }) as unknown as typeof fetch
      ldapPeople['max'] = 'uid=max,ou=people,dc=example,dc=org'
      const id = await addMember({ ldapUid: 'max' })

      await memberService.deleteMember(id)

      expect(calls).toEqual(['GET /api/v3/core/users/', 'DELETE /api/v3/core/users/4/'])
      expect(await count(schema.members)).toBe(0)
      expect(ldapDeleted.length).toBe(1)
    })

    test('does not call authentik when not enabled', async () => {
      process.env['AUTHENTIK_URL'] = 'https://idp.example.org'
      resetConfig()
      process.env['AUTHENTIK_TOKEN'] = 'not-a-real-token'
      resetConfig()
      delete process.env['AUTHENTIK_DELETE_USERS']
      resetConfig()
      const fetchSpy = spyOn(globalThis, 'fetch')
      ldapPeople['max'] = 'uid=max,ou=people,dc=example,dc=org'
      const id = await addMember({ ldapUid: 'max' })
      await memberService.deleteMember(id)
      expect(fetchSpy).not.toHaveBeenCalled()
      fetchSpy.mockRestore()
    })
  })
})
