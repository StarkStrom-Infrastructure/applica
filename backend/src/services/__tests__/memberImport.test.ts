// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resetConfig } from '../../config'

/**
 * CSV import: row validation, duplicates, the dry-run token. The stand-in
 * database serves the existing members; the transaction tests need
 * TEST_DATABASE_URL (a throwaway PostgreSQL).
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
  FRONTEND_ORIGIN: 'https://portal.example.org',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
})) {
  if (key === 'DATABASE_URL' && TEST_DB) process.env[key] = value
  else if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

const { overrideDb } = await import('../../db/db')
const { flushAuditLog } = await import('../auditLog')
const imp = await import('../memberImport')

// ---- stand-in database: the existing members, and an insert log ----
type ExistingRow = { firstName: string; lastName: string; birthDate: string | null; emailPrivate: string | null; emailUniversity: string | null; membershipNumber: string | null }
let existing: ExistingRow[] = []
let inserted: Array<Record<string, unknown>[]> = []
const fake = {
  select: () => ({ from: async (): Promise<ExistingRow[]> => existing }),
  insert: () => ({
    values: (rows: Record<string, unknown>[]) => ({
      returning: async (): Promise<unknown[]> => {
        inserted.push(rows)
        return rows.map((r, i) => ({ ...r, id: inserted.length * 100 + i, ibanEncrypted: r['ibanEncrypted'] ?? null, bicEncrypted: null }))
      },
    }),
  }),
  execute: async (): Promise<void> => undefined,
  transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(fake),
}
let restoreDb: (() => void) | undefined
beforeAll(() => {
  restoreDb = overrideDb(fake)
})
afterAll(() => {
  restoreDb?.()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const HEAD = 'Vorname;Nachname;Startdatum;Geburtsdatum;Private E-Mail;Hochschul-E-Mail;Mobil;Land;Typ;Ehrenmitglied;Zahlungsweise;IBAN;BIC;Mitgliedsnummer'
const csv = (...lines: string[]): Uint8Array => new TextEncoder().encode([HEAD, ...lines].join('\n'))
const ok = (n: string, extra = ''): string => `${n};Test;01.04.2024;;${n.toLowerCase()}@example.org;;;;;;transfer;;;${extra}`

describe('validateRow', () => {
  const cells = (over: Record<string, string> = {}): Parameters<typeof imp.validateRow>[0] => ({ firstName: 'Erika', lastName: 'Muster', membershipStartDate: '01.04.2024', ...over })

  test('a minimal row is accepted, dates become ISO, defaults apply', () => {
    const { values, issues } = imp.validateRow(cells({ birthDate: '1.2.2000' }))
    expect(issues).toEqual([])
    expect(values).toMatchObject({ firstName: 'Erika', membershipStartDate: '2024-04-01', birthDate: '2000-02-01', membershipType: 'regular', paymentMethod: 'direct_debit', isHonoraryMember: false })
  })
  test('required fields', () => {
    const { issues } = imp.validateRow({ firstName: '', lastName: 'M', membershipStartDate: '' })
    expect(issues).toEqual([{ field: 'firstName', code: 'required' }, { field: 'membershipStartDate', code: 'required' }])
  })
  test('field and reason per problem, same rules as the form', () => {
    const { values, issues } = imp.validateRow(cells({
      birthDate: '31.02.2000', emailPrivate: 'not-an-address', phoneMobile: '12', country: 'Deutschland',
      membershipType: 'king', isHonoraryMember: 'vielleicht', paymentMethod: 'cash', iban: 'DE00 1234', bic: 'XX', sepaMandateSignedOn: '01.01.1999',
    }))
    expect(values).toBeUndefined()
    expect(issues.map((i) => i.field).sort()).toEqual(
      ['bic', 'isHonoraryMember', 'birthDate', 'iban', 'country', 'phoneMobile', 'emailPrivate', 'sepaMandateSignedOn', 'membershipType', 'paymentMethod'].sort()
    )
    expect(issues.find((i) => i.field === 'emailPrivate')?.code).toBe('invalid_email')
    expect(issues.find((i) => i.field === 'sepaMandateSignedOn')?.code).toBe('mandate_too_old')
  })
  test('IBAN is normalised, a German mobile number gets +49, a country code upper case', () => {
    const { values, issues } = imp.validateRow(cells({ iban: 'de89 3704 0044 0532 0130 00', bic: 'cobadeff', phoneMobile: '0151 2345678', country: 'de', paymentMethod: 'Lastschrift', typ: '' }))
    expect(issues).toEqual([])
    expect(values).toMatchObject({ iban: 'DE89370400440532013000', bic: 'COBADEFF', phoneMobile: '+491512345678', country: 'DE', paymentMethod: 'direct_debit' })
  })
  test('bank details of a transfer row are not judged', () => {
    expect(imp.validateRow(cells({ paymentMethod: 'Überweisung', iban: 'garbage' })).issues).toEqual([])
  })
  test('German words for type and booleans', () => {
    const { values } = imp.validateRow(cells({ membershipType: 'Fördermitglied', isHonoraryMember: 'ja' }))
    expect(values).toMatchObject({ membershipType: 'supporting', isHonoraryMember: true })
  })
  test('values longer than the column are an error, not a failed commit', () => {
    expect(imp.validateRow(cells({ firstName: 'x'.repeat(101) })).issues).toEqual([{ field: 'firstName', code: 'too_long', params: { max: 100 } }])
  })
})

describe('dry run', () => {
  beforeEach(() => {
    imp.clearPendingImports()
    existing = []
    inserted = []
  })

  test('classifies create / skip-duplicate / error and writes nothing', async () => {
    existing = [{ firstName: 'Ina', lastName: 'Alt', birthDate: '2000-01-01', emailPrivate: 'old@example.org', emailUniversity: null, membershipNumber: '7' }]
    const res = await imp.dryRun(
      csv(
        ok('Neu'), // create
        'Kopie;Alt;01.04.2024;;OLD@example.org;;;;;;transfer;;;', // existing e-mail, case-insensitive
        'Ina;ALT;01.04.2024;01.01.2000;;;;;;;transfer;;;', // existing name + birth date
        'Zwei;Test;01.04.2024;;neu@example.org;;;;;;transfer;;;', // same e-mail as row 2 of the file
        'Nochmal;Person;01.04.2024;05.05.2005;;;;;;;transfer;;;',
        'nochmal;person;01.04.2024;05.05.2005;;;;;;;transfer;;;', // same name + birth date as the row above
        ';Kaputt;;;;;;;;;transfer;;;', // errors
        'Nummer;Test;01.04.2024;;;;;;;;transfer;;;7', // number of an existing member
      ),
      'boss'
    )
    expect(res.rows.map((r) => r.status)).toEqual(['create', 'skip-duplicate', 'skip-duplicate', 'skip-duplicate', 'create', 'skip-duplicate', 'error', 'error'])
    expect(res.rows.map((r) => r.row)).toEqual([2, 3, 4, 5, 6, 7, 8, 9])
    expect(res.rows[1]?.duplicateOf).toEqual({ kind: 'existing', by: 'email' })
    expect(res.rows[2]?.duplicateOf).toEqual({ kind: 'existing', by: 'name_birth_date' })
    expect(res.rows[3]?.duplicateOf).toEqual({ kind: 'file', row: 2, by: 'email' })
    expect(res.rows[5]?.duplicateOf).toEqual({ kind: 'file', row: 6, by: 'name_birth_date' })
    expect(res.rows[6]?.issues.map((i) => i.field)).toEqual(['firstName', 'membershipStartDate'])
    expect(res.rows[7]?.issues).toEqual([{ field: 'membershipNumber', code: 'number_in_use' }])
    expect(res.counts).toEqual({ total: 8, create: 2, skipDuplicate: 4, error: 2, warning: 0 })
    expect(inserted).toEqual([])
  })

  test('a duplicate membership number inside the file is an error', async () => {
    const res = await imp.dryRun(csv(ok('Eins', '5'), ok('Zwei', '5')), 'boss')
    expect(res.rows.map((r) => r.status)).toEqual(['create', 'error'])
  })

  test('names and mails compare after NFC, whitespace and case; no e-mail and no birth date is a warning', async () => {
    existing = [{ firstName: 'Jörg', lastName: 'von  Mustermann', birthDate: '2000-01-01', emailPrivate: null, emailUniversity: null, membershipNumber: null }]
    const decomposed = 'Jo\u0308rg;von Mustermann;01.04.2024;01.01.2000;;;;;;;transfer;;;'
    const res = await imp.dryRun(csv(decomposed, ok('Warn').replace('warn@example.org', '')), 'boss')
    expect(res.rows.map((r) => r.status)).toEqual(['skip-duplicate', 'create'])
    expect(res.rows[1]?.warnings).toEqual(['no_email_no_birth_date'])
    expect(res.counts.warning).toBe(1)
  })

  test('limits: file size, no data rows', async () => {
    await expect(imp.dryRun(new Uint8Array(1024 * 1024 + 1), 'boss')).rejects.toMatchObject({ status: 413 })
    await expect(imp.dryRun(csv(), 'boss')).rejects.toMatchObject({ status: 400 })
    await expect(imp.dryRun(new TextEncoder().encode('Foo;Bar\n1;2'), 'boss')).rejects.toMatchObject({ status: 400 })
  })

  test('the error report is formula-safe and holds no cell values besides the names', async () => {
    const res = await imp.dryRun(csv('=cmd|x;+Evil;;;;;;;;;transfer;;;'), 'boss')
    const report = imp.errorReportCsv(res.token, 'boss')
    expect(report.startsWith('﻿Zeile;Status;Vorname;Nachname;Feld;Grund')).toBe(true)
    expect(report).toContain("'=cmd|x;'+Evil;Startdatum;Pflichtfeld")
  })
})

describe('commit and token', () => {
  beforeEach(() => {
    imp.clearPendingImports()
    existing = []
    inserted = []
  })

  test('imports exactly the previewed rows, numbers continue after the highest one, token is single use', async () => {
    existing = [{ firstName: 'Ina', lastName: 'Alt', birthDate: null, emailPrivate: null, emailUniversity: null, membershipNumber: '41' }]
    const { token } = await imp.dryRun(csv(ok('Eins', '50'), ok('Zwei'), ok('Drei'), 'Eins;Test;01.04.2024;;eins@example.org;;;;;;transfer;;;'), 'boss')
    const done = await imp.commitImport(token, 'boss')
    expect(done.created.map((m) => m.membershipNumber)).toEqual(['50', '51', '52'])
    expect(done.counts).toMatchObject({ total: 4, create: 3, skipDuplicate: 1 })
    expect(inserted).toHaveLength(1)
    await expect(imp.commitImport(token, 'boss')).rejects.toMatchObject({ status: 404 })
    await flushAuditLog()
  })

  test('bank details are stored encrypted', async () => {
    const { token } = await imp.dryRun(csv('Bank;Test;01.04.2024;;bank@example.org;;;;;;;DE89 3704 0044 0532 0130 00;;'), 'boss')
    await imp.commitImport(token, 'boss')
    const row = inserted[0]?.[0] as Record<string, unknown>
    expect(row['iban']).toBeUndefined()
    expect(String(row['ibanEncrypted'])).not.toContain('DE89')
    expect(row['sepaMandateSignedOn']).toBe('2024-04-01')
  })

  test('a unique violation from the insert is a 409 and keeps the token', async () => {
    const { token } = await imp.dryRun(csv(ok('Eins')), 'boss')
    const real = fake.insert
    fake.insert = (() => { throw Object.assign(new Error('dup'), { code: '23505' }) }) as never
    try {
      await expect(imp.commitImport(token, 'boss')).rejects.toMatchObject({ status: 409 })
    } finally {
      fake.insert = real
    }
    expect((await imp.commitImport(token, 'boss')).created).toHaveLength(1)
  })

  test('only up to nine digits count as a number for the next one', async () => {
    existing = [{ firstName: 'I', lastName: 'A', birthDate: null, emailPrivate: null, emailUniversity: null, membershipNumber: '12345678901234' }]
    const { token } = await imp.dryRun(csv(ok('Eins')), 'boss')
    expect((await imp.commitImport(token, 'boss')).created[0]?.membershipNumber).toBe('1')
  })

  test('another user and an unknown token get 404, nothing is imported', async () => {
    const { token } = await imp.dryRun(csv(ok('Eins')), 'boss')
    await expect(imp.commitImport(token, 'other')).rejects.toMatchObject({ status: 404 })
    await expect(imp.commitImport('x'.repeat(43), 'boss')).rejects.toMatchObject({ status: 404 })
    expect(() => imp.errorReportCsv(token, 'other')).toThrow()
    expect(inserted).toEqual([])
    // the owner can still commit
    expect((await imp.commitImport(token, 'boss')).created).toHaveLength(1)
  })

  test('an expired token is 410 for its owner', async () => {
    const t0 = Date.now()
    const { token } = await imp.dryRun(csv(ok('Eins')), 'boss', t0)
    await expect(imp.commitImport(token, 'boss', { now: t0 + imp.IMPORT_TOKEN_TTL_MS })).rejects.toMatchObject({ status: 410 })
    expect(inserted).toEqual([])
  })

  test('a new dry run replaces the previous one of the same user', async () => {
    const first = await imp.dryRun(csv(ok('Eins')), 'boss')
    await imp.dryRun(csv(ok('Zwei')), 'boss')
    await expect(imp.commitImport(first.token, 'boss')).rejects.toMatchObject({ status: 404 })
  })

  test('someone created a duplicate since the dry run: 409, nothing written, token stays', async () => {
    const { token } = await imp.dryRun(csv(ok('Eins')), 'boss')
    existing = [{ firstName: 'X', lastName: 'Y', birthDate: null, emailPrivate: 'eins@example.org', emailUniversity: null, membershipNumber: null }]
    await expect(imp.commitImport(token, 'boss')).rejects.toMatchObject({ status: 409 })
    expect(inserted).toEqual([])
    existing = []
    expect((await imp.commitImport(token, 'boss')).created).toHaveLength(1)
  })
})

describe.skipIf(!TEST_DB)('commit in PostgreSQL (TEST_DATABASE_URL)', () => {
  let db: typeof import('../../db/index')['db']
  let schema: typeof import('../../db/schema')
  let realRestore: (() => void) | undefined

  beforeAll(async () => {
    const { drizzle } = await import('drizzle-orm/postgres-js')
    const postgres = (await import('postgres')).default
    schema = await import('../../db/schema')
    db = drizzle(postgres(TEST_DB as string), { schema })
    realRestore = overrideDb(db)
    const orm = await import('drizzle-orm')
    await db.execute(orm.sql.raw('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'))
    const dir = new URL('../../db/migrations/', import.meta.url)
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
      for (const stmt of readFileSync(new URL(f, dir), 'utf8').split('--> statement-breakpoint')) await db.execute(orm.sql.raw(stmt))
    }
  })
  afterEach(async () => {
    await db.delete(schema.members)
    imp.clearPendingImports()
  })
  afterAll(() => realRestore?.())

  test('rows land in the database with encrypted IBAN and a mandate date', async () => {
    const { token } = await imp.dryRun(csv(ok('Eins'), 'Bank;Test;01.04.2024;;bank@example.org;;;;;;;DE89 3704 0044 0532 0130 00;;'), 'boss')
    await imp.commitImport(token, 'boss')
    const rows = await db.select().from(schema.members).orderBy(schema.members.id)
    expect(rows.map((r) => r.membershipNumber)).toEqual(['1', '2'])
    expect(rows[1]?.ibanEncrypted).toBeTruthy()
    expect(rows[1]?.ibanEncrypted).not.toContain('DE89')
    expect(rows[1]?.ldapUid).toBeNull()
  })

  test('a failure in the middle rolls everything back and keeps the token', async () => {
    const { token } = await imp.dryRun(csv(ok('Eins'), ok('Zwei'), ok('Drei')), 'boss')
    // The second insert statement fails: the first chunk must not survive
    let calls = 0
    const failing = new Proxy(db, {
      get(target, prop) {
        if (prop === 'transaction') {
          return (fn: (tx: unknown) => Promise<unknown>) =>
            target.transaction((tx) =>
              fn(new Proxy(tx, {
                get(t, p) {
                  if (p === 'insert') {
                    return (...a: unknown[]) => {
                      if (++calls === 2) throw new Error('disk full')
                      return (t.insert as (...x: unknown[]) => unknown)(...a)
                    }
                  }
                  const v = Reflect.get(t, p)
                  return typeof v === 'function' ? v.bind(t) : v
                },
              }))
            )
        }
        const v = Reflect.get(target, prop)
        return typeof v === 'function' ? v.bind(target) : v
      },
    })
    const restore = overrideDb(failing)
    try {
      await expect(imp.commitImport(token, 'boss', { chunkSize: 2 })).rejects.toMatchObject({ status: 500 })
    } finally {
      restore()
    }
    expect(await db.select().from(schema.members)).toHaveLength(0)
    // retry works: the token was not used up
    expect((await imp.commitImport(token, 'boss')).created).toHaveLength(3)
  })
})
