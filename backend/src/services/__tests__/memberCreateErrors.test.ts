// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'

/**
 * Member creation errors and accepting an application. Drizzle 0.45 wraps
 * driver errors (DrizzleQueryError): code and constraint are on `cause`.
 * Accepting claims the pending row first (a double accept creates one
 * member) and hands it back as pending when member creation fails.
 */
// test files share one process, so they are removed again afterwards.
const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  // Lets each test use its own address, so the rate limits don't add up
  TRUST_PROXY: 'true',
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

type Row = Record<string, unknown>
const application = {
  id: 7, status: 'pending', firstName: 'A', lastName: 'B', birthDate: '2000-01-01', faculty: null, studentId: null,
  street: 's', houseNumber: '1', postalCode: '80000', city: 'M', phoneLandline: null, phoneMobile: null,
  emailUniversity: null, emailPrivate: 'a@example.org', emergencyContactName: null, emergencyContactPhone: null,
  signedPlace: 'M', signedAt: '2026-01-01', accountHolder: 'A B', ibanEncrypted: null, bicEncrypted: null,
  courseId: null, degree: null, semester: null, signaturePng: null,
  consentPublicationAt: new Date('2026-01-02T10:00:00Z'),
  declarationsVersion: 'v-app',
}
let insertErrors: unknown[] = []
let inserts = 0
const inserted: Row[] = []
let claimable = true
const updates: Row[] = []

/** A drizzle query chain; set() is recorded, awaiting gives the given rows */
function chain(rows: () => unknown): unknown {
  const q: Record<string, unknown> = {}
  for (const m of ['from', 'where', 'limit']) q[m] = (): unknown => q
  q['set'] = (arg: Row): unknown => {
    updates.push(arg)
    return q
  }
  q['returning'] = (): Promise<unknown> => Promise.resolve(claimable ? [{ id: 7 }] : [])
  q['catch'] = (rej: (e: unknown) => unknown): Promise<unknown> => Promise.resolve(rows()).catch(rej)
  q['then'] = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown): Promise<unknown> =>
    Promise.resolve(rows()).then(res, rej)
  return q
}

const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({
    select: (): unknown => chain(() => [application]),
    update: (): unknown => chain(() => []),
    delete: (): unknown => chain(() => []),
    // Membership number lookup
    transaction: (): Promise<unknown> => Promise.resolve([]),
    insert: (): unknown => ({
      values: (v: Row) => ({
        returning: (): Promise<unknown> => {
          inserts += 1
          inserted.push(v)
          const err = insertErrors.shift()
          if (err) return Promise.reject(err as Error)
          return Promise.resolve([{ id: 42, firstName: 'A', lastName: 'B', membershipNumber: '5' }])
        },
      }),
    }),
})
const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: (): Promise<never> => Promise.reject(new Error('no ldap')),
  safeUnbind: (): Promise<void> => Promise.resolve(),
})

const { createMember, pgErrorCode, pgErrorConstraint } = await import('../memberService')
const { acceptApplication } = await import('../membershipApplicationService')

afterAll(() => {
  restoreDb()
  restoreLdap()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const wrapped = (code: string, constraint: string): Error =>
  Object.assign(new Error('Failed query'), { cause: Object.assign(new Error('dup'), { code, constraint_name: constraint }) })

const base = { firstName: 'A', lastName: 'B', membershipType: 'regular', paymentMethod: 'transfer' } as never

beforeEach(() => {
  insertErrors = []
  inserts = 0
  claimable = true
  updates.length = 0
  inserted.length = 0
})

describe('pg error fields', () => {
  test('are read from cause or the error itself', () => {
    expect(pgErrorCode(wrapped('23505', 'x'))).toBe('23505')
    expect(pgErrorCode({ code: '23505' })).toBe('23505')
    expect(pgErrorConstraint(wrapped('23505', 'x'))).toBe('x')
    expect(pgErrorCode(undefined)).toBeUndefined()
  })
})

describe('membership number collision with a wrapped error', () => {
  test('an explicit number answers 409', async () => {
    insertErrors = [wrapped('23505', 'members_membership_number_unique')]
    const err = await createMember(({ ...(base as object), membershipNumber: '5' } as never)).catch((e: unknown) => e)
    expect((err as { status?: number }).status).toBe(409)
    expect(inserts).toBe(1)
  })

  test('a generated number is retried', async () => {
    insertErrors = [wrapped('23505', 'members_membership_number_unique')]
    await createMember(base)
    expect(inserts).toBe(2)
  })

  test('another constraint is not retried', async () => {
    insertErrors = [wrapped('23505', 'members_email_unique')]
    await expect(createMember(base)).rejects.toThrow('Failed to create member')
    expect(inserts).toBe(1)
  })
})

describe('acceptApplication', () => {
  test('carries the publication consent over to the member', async () => {
    await acceptApplication(7, '2026-02-01', 'board')
    expect(inserted[0]?.['publicationConsentAt']).toEqual(new Date('2026-01-02T10:00:00Z'))
  })

  test('copies the application\'s declarations version as the consent version', async () => {
    await acceptApplication(7, '2026-02-01', 'board')
    expect(inserted[0]?.['publicationConsentVersion']).toBe('v-app')
  })

  test('a member created by the board with a consent gets the current version', async () => {
    await createMember(({ ...(base as object), publicationConsentAt: new Date() } as never))
    expect(inserted[0]?.['publicationConsentVersion']).toEqual(expect.any(String))
    expect(inserted[0]?.['publicationConsentWithdrawnAt']).toBeNull()
  })

  test('claims, creates the member and links it', async () => {
    const m = await acceptApplication(7, '2026-02-01', 'board')
    expect((m as Row)['id']).toBe(42)
    expect(updates[0]).toMatchObject({ status: 'accepted', reviewedBy: 'board' })
    expect(updates.at(-1)).toMatchObject({ memberId: 42 })
  })

  test('a lost claim (double accept) creates no member and answers 409', async () => {
    claimable = false
    const err = await acceptApplication(7, '2026-02-01', 'board').catch((e: unknown) => e)
    expect((err as { status?: number }).status).toBe(409)
    expect(inserts).toBe(0)
  })

  test('a failing member creation reverts the status to pending', async () => {
    insertErrors = [new Error('db down')]
    await expect(acceptApplication(7, '2026-02-01', 'board')).rejects.toThrow('Failed to create member')
    expect(updates.at(-1)).toMatchObject({ status: 'pending', reviewedBy: null, reviewedAt: null })
  })
})
