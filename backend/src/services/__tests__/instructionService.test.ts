// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resetConfig } from '../../config'

// Needs PostgreSQL (TEST_DATABASE_URL, a throwaway database); the CSV test runs without.
const TEST_DB = process.env['TEST_DATABASE_URL']
const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: TEST_DB ?? 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
})) {
  if (key === 'DATABASE_URL' && TEST_DB) process.env[key] = value
  else if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()
afterAll(() => {
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const service = await import('../instructionService')
const SIG = { signaturePng: 'data:image/png;base64,AAAA', signedPlace: 'Musterstadt' }

describe('overview CSV', () => {
  test('instruction names and member names cannot start a formula', () => {
    const csv = service.overviewCsv({
      instructions: [{ id: 1, name: '=HYPERLINK("x")', version: 1 }],
      rows: [{ memberId: 1, firstName: '+Erika', lastName: '@Muster', membershipNumber: '-1', cells: { 1: { status: 'done', validUntil: null, confirmedAt: null, recordId: 1 } } }],
    })
    const [header, row] = csv.replace(/^\uFEFF/, '').split('\r\n')
    expect(header).toContain(`"'=HYPERLINK(""x"") (status)"`)
    expect(row).toBe(`'-1;'@Muster;'+Erika;done;`)
  })
})

describe.skipIf(!TEST_DB)('instructions in PostgreSQL (TEST_DATABASE_URL)', () => {
  let db: typeof import('../../db/index')['db']
  let restoreDb: () => void
  let schema: typeof import('../../db/schema')
  let eq: typeof import('drizzle-orm')['eq']
  let n = 0

  const addMember = async (): Promise<number> => {
    n += 1
    const [row] = await db
      .insert(schema.members)
      .values({ firstName: `Erika${n}`, lastName: `Muster${n}`, membershipNumber: String(3000 + n), emailPrivate: `e${n}@example.org`, membershipStartDate: '2020-01-01', ldapUid: `erika${n}` })
      .returning({ id: schema.members.id })
    return (row as { id: number }).id
  }
  const acks = (instructionId: number) =>
    db.select().from(schema.instructionAcknowledgements).where(eq(schema.instructionAcknowledgements.instructionId, instructionId))

  beforeAll(async () => {
    const { drizzle } = await import('drizzle-orm/postgres-js')
    const postgres = (await import('postgres')).default
    schema = await import('../../db/schema')
    ;({ eq } = await import('drizzle-orm'))
    db = drizzle(postgres(TEST_DB as string), { schema })
    restoreDb = (await import('../../db/db')).overrideDb(db)
    const { sql } = await import('drizzle-orm')
    await db.execute(sql.raw('DROP SCHEMA public CASCADE; CREATE SCHEMA public'))
    const dir = new URL('../../db/migrations/', import.meta.url)
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      for (const stmt of readFileSync(new URL(f, dir), 'utf8').split('--> statement-breakpoint')) await db.execute(sql.raw(stmt))
    }
  })

  afterEach(async () => {
    await db.delete(schema.instructions)
    await db.delete(schema.members)
  })

  afterAll(() => restoreDb())

  test('a new version deletes unconfirmed signatures of the old one and keeps confirmed ones', async () => {
    const [a, b] = [await addMember(), await addMember()]
    const ins = await service.createInstruction({ name: 'Werkstatt', appliesToAll: true })
    const pending = await service.signInstruction(a, ins.id, { version: 1, ...SIG })
    const done = await service.signInstruction(b, ins.id, { version: 1, ...SIG })
    await service.confirmAcknowledgement(done.id, 'inst')

    const result = await service.updateInstruction(ins.id, { bumpVersion: true })
    expect(result?.row.version).toBe(2)
    expect(result?.changed).toContain('version')
    const left = await acks(ins.id)
    expect(left.map((r) => r.id)).toEqual([done.id])
    expect((await service.listPendingConfirmations()).length).toBe(0)
    expect((await service.listOwnInstructions(b)).find((i) => i.id === ins.id)?.status).toBe('outdated')
    await expect(service.confirmAcknowledgement(pending.id, 'inst')).rejects.toMatchObject({ code: 'not_found' })
  })

  test('a signature racing a bump is refused, not left behind', async () => {
    const m = await addMember()
    const ins = await service.createInstruction({ name: 'Rennen', appliesToAll: true })
    const { sql } = await import('drizzle-orm')
    // Hold the bump's row lock while the member signs v1
    let release: () => void = () => undefined
    const held = new Promise<void>((r) => (release = r))
    const bump = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM instructions WHERE id = ${ins.id} FOR UPDATE`)
      await tx.execute(sql`UPDATE instructions SET version = version + 1 WHERE id = ${ins.id}`)
      await held
    })
    const sign = service.signInstruction(m, ins.id, { version: 1, ...SIG })
    await new Promise((r) => setTimeout(r, 200))
    release()
    await bump
    await expect(sign).rejects.toMatchObject({ code: 'stale_version' })
    expect(await acks(ins.id)).toEqual([])
  })

  test('two bumps at once both count', async () => {
    const ins = await service.createInstruction({ name: 'HV' })
    await Promise.all([service.updateInstruction(ins.id, { bumpVersion: true }), service.updateInstruction(ins.id, { bumpVersion: true })])
    expect((await service.listInstructions()).find((i) => i.id === ins.id)?.version).toBe(3)
  })

  test('a signature of an old version cannot be confirmed or rejected', async () => {
    const m = await addMember()
    const ins = await service.createInstruction({ name: 'Elektrik', appliesToAll: true })
    const s = await service.signInstruction(m, ins.id, { version: 1, ...SIG })
    // Bypass the bump (which would delete it): the version moves on underneath
    await db.update(schema.instructions).set({ version: 2 }).where(eq(schema.instructions.id, ins.id))
    await expect(service.confirmAcknowledgement(s.id, 'inst')).rejects.toMatchObject({ code: 'stale_version' })
    await expect(service.rejectAcknowledgement(s.id)).rejects.toMatchObject({ code: 'stale_version' })
    expect((await acks(ins.id))[0]?.confirmedAt).toBeNull()
  })

  test('reject deletes the pending signature, the member can sign again', async () => {
    const m = await addMember()
    const ins = await service.createInstruction({ name: 'Mechanik', appliesToAll: true })
    const s = await service.signInstruction(m, ins.id, { version: 1, ...SIG })
    await service.rejectAcknowledgement(s.id)
    expect(await acks(ins.id)).toEqual([])
    await expect(service.rejectAcknowledgement(s.id)).rejects.toMatchObject({ code: 'not_found' })
    expect((await service.signInstruction(m, ins.id, { version: 1, ...SIG })).version).toBe(1)
  })

  test('a paper entry counts from the paper day and can be corrected', async () => {
    const m = await addMember()
    const ins = await service.createInstruction({ name: 'Verein', appliesToAll: true, validityMonths: 12 })
    const p = await service.recordPaperEntry(m, { instructionId: ins.id, receivedOn: '2026-01-31', note: 'Papier' }, 'boss')
    let own = (await service.listOwnInstructions(m, new Date('2026-06-01T00:00:00Z'))).find((i) => i.id === ins.id)
    expect(own?.status).toBe('done')
    expect(own?.validUntil?.toISOString().slice(0, 10)).toBe('2027-01-31')

    await service.updatePaperEntry(p.id, { receivedOn: '2025-02-28', note: null }, 'boss2')
    const [row] = await acks(ins.id)
    expect(row?.signedAt.toISOString()).toBe('2025-02-28T12:00:00.000Z')
    expect(row?.note).toBeNull()
    expect(row?.recordedBy).toBe('boss2')
    own = (await service.listOwnInstructions(m, new Date('2026-06-01T00:00:00Z'))).find((i) => i.id === ins.id)
    expect(own?.status).toBe('expired')

    const ov = await service.overview({}, new Date('2026-06-01T00:00:00Z'))
    expect(ov.rows.find((r) => r.memberId === m)?.cells[ins.id]?.recordId).toBe(p.id)
  })

  test('a signed entry cannot be changed as paper', async () => {
    const m = await addMember()
    const ins = await service.createInstruction({ name: 'Signiert', appliesToAll: true })
    const s = await service.signInstruction(m, ins.id, { version: 1, ...SIG })
    await expect(service.updatePaperEntry(s.id, { note: 'x' }, 'boss')).rejects.toMatchObject({ code: 'not_paper' })
    await expect(service.deletePaperEntry(s.id)).rejects.toMatchObject({ code: 'not_paper' })
  })
})
