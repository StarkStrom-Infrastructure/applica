// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { resetConfig } from '../../config'
import { readdirSync, readFileSync } from 'node:fs'

// Pure rules first; the PostgreSQL part (TEST_DATABASE_URL, a throwaway
// database) covers the status transitions, the send checks and the snapshot.
const TEST_DB = process.env['TEST_DATABASE_URL']
const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: TEST_DB ?? 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  SMTP_FROM_NAME: 'Applica Test',
  SMTP_FROM_EMAIL: 'noreply@example.org',
  SMTP_REPLY_TO: 'board@example.org',
  DUNNING_BANK_DETAILS: 'Example e. V.\\nIBAN DE00 0000',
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

const { DunningDryRun, DunningStatusUpdate, semesterPeriod } = await import('../../models/dunning')
const { letterFromSnapshot, snapshotOf } = await import('../dunningLetter')
const dunning = await import('../dunningService')
type Letter = NonNullable<ReturnType<typeof letterFromSnapshot>>

const claimInput = { memberIds: [1], semesters: ['WS 2025/26'], dueDate: '2099-01-01' }
const claim = DunningDryRun.parse(claimInput)

describe('semester validation', () => {
  const parses = (semesters: string[]): boolean => DunningDryRun.safeParse({ ...claimInput, semesters }).success

  test('a plausible range is accepted', () => {
    expect(parses(['SS 2026', 'WS 2025/26'])).toBe(true)
  })
  test('absurd years are rejected', () => {
    expect(parses(['SS 9999'])).toBe(false)
    expect(parses(['SS 1999'])).toBe(false)
    expect(parses(['WS 9998/99'])).toBe(false)
  })
  test('a winter semester must be consecutive years', () => {
    expect(parses(['WS 2025/27'])).toBe(false)
  })
  test('semester periods', () => {
    expect(semesterPeriod('WS 2025/26')).toEqual({ start: '2025-10-01', end: '2026-03-31' })
    expect(semesterPeriod('SS 2026')).toEqual({ start: '2026-04-01', end: '2026-09-30' })
  })
})

describe('status update body', () => {
  test('a reason is trimmed and bounded', () => {
    expect(DunningStatusUpdate.safeParse({ status: 'open', reason: ' wrongly marked paid ' }).data?.reason).toBe('wrongly marked paid')
    expect(DunningStatusUpdate.safeParse({ status: 'open', reason: 'x' }).success).toBe(false)
  })
})

describe('claim hash', () => {
  test('is independent of order and duplicates, and changes with every input', () => {
    const h = dunning.claimHash([1, 2, 3], claim)
    expect(dunning.claimHash([3, 2, 1, 2], claim)).toBe(h)
    expect(dunning.claimHash([1, 2], claim)).not.toBe(h)
    expect(dunning.claimHash([1, 2, 3], { ...claim, semesters: ['SS 2026'] })).not.toBe(h)
    expect(dunning.claimHash([1, 2, 3], { ...claim, dueDate: '2099-01-02' })).not.toBe(h)
    expect(dunning.claimHash([1, 2, 3], { ...claim, overridePaid: true })).not.toBe(h)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('letter snapshot', () => {
  const letter: Letter = {
    stage: 2,
    firstName: 'Erika',
    lastName: 'Muster',
    membershipNumber: '42',
    street: 'Teststr.',
    houseNumber: '1',
    postalCode: '12345',
    city: 'Musterstadt',
    membershipEndDate: null,
    semesters: ['WS 2025/26'],
    semesterFeeCents: 1500,
    chargebackFeeCents: 0,
    amountCents: 1500,
    dueDate: '2026-12-01',
    firstSentAt: new Date('2026-10-01T10:00:00Z'),
    previousDueDate: '2026-10-15',
    signerName: 'Vera Vorstand',
    signerPhone: null,
    freeText: null,
    bankDetails: 'IBAN DE00 0000',
    footer: 'Example e. V.',
    issuedAt: new Date('2026-11-17T12:00:00Z'),
  }

  test('survives a JSON round trip, dates included', () => {
    expect(letterFromSnapshot(JSON.parse(JSON.stringify(snapshotOf(letter))))).toEqual(letter)
  })
  test('something that is not a letter is refused', () => {
    expect(letterFromSnapshot(null)).toBeNull()
    expect(letterFromSnapshot({ stage: 3 })).toBeNull()
    expect(letterFromSnapshot({ ...snapshotOf(letter), issuedAt: 'nonsense' })).toBeNull()
  })
})

describe.skipIf(!TEST_DB)('dunning in PostgreSQL (TEST_DATABASE_URL)', () => {
  let db: typeof import('../../db/index')['db']
  let restoreDb: () => void
  let schema: typeof import('../../db/schema')
  let sendMail: ReturnType<typeof spyOn>
  const operatorUid = 'vorstand'

  const addMember = async (over: Partial<typeof schema.members.$inferInsert> = {}): Promise<number> => {
    const [row] = await db
      .insert(schema.members)
      .values({
        firstName: 'Erika',
        lastName: 'Muster',
        emailPrivate: 'erika@example.org',
        membershipStartDate: '2020-01-01',
        street: 'Teststr.',
        city: 'Musterstadt',
        ...over,
      })
      .returning({ id: schema.members.id })
    return (row as { id: number }).id
  }
  const signer = { uid: operatorUid, name: 'Vera Vorstand' }
  const hashOf = (ids: number[]): string => dunning.claimHash(ids, claim)

  beforeAll(async () => {
    const { drizzle } = await import('drizzle-orm/postgres-js')
    const postgres = (await import('postgres')).default
    schema = await import('../../db/schema')
    db = drizzle(postgres(TEST_DB as string), { schema })
    restoreDb = (await import('../../db/db')).overrideDb(db)
    const { sql } = await import('drizzle-orm')
    const mail = await import('../emailService')
    sendMail = spyOn(mail.transporter, 'sendMail').mockResolvedValue({} as never)
    await db.execute(sql.raw('DROP SCHEMA public CASCADE; CREATE SCHEMA public'))
    const dir = new URL('../../db/migrations/', import.meta.url)
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
      for (const stmt of readFileSync(new URL(f, dir), 'utf8').split('--> statement-breakpoint')) await db.execute(sql.raw(stmt))
    }
  })

  afterEach(async () => {
    sendMail.mockClear()
    await db.delete(schema.dunningCases)
    await db.delete(schema.members)
  })

  afterAll(() => {
    restoreDb()
    sendMail.mockRestore()
  })

  test('a send needs the hash of its dry run', async () => {
    const id = await addMember()
    const plan = await dunning.dryRunFirstNotices([id], claim)
    expect(plan).toMatchObject({ count: 1, total: 1, skipped: [] })
    await expect(dunning.sendFirstNotices([id], claim, signer, 'f'.repeat(64))).rejects.toMatchObject({ status: 409 })
    expect(sendMail).not.toHaveBeenCalled()
    const results = await dunning.sendFirstNotices([id], claim, signer, plan.hash)
    expect(results).toMatchObject([{ memberId: id, status: 'sent' }])
    expect(sendMail).toHaveBeenCalledTimes(1)
    // The hash is for exactly this selection
    await expect(dunning.sendFirstNotices([id, id + 1], claim, signer, plan.hash)).rejects.toMatchObject({ status: 409 })
  })

  test('honorary members, members outside the semester and exempt ones are left out', async () => {
    const honorary = await addMember({ isHonoraryMember: true })
    const honoraryType = await addMember({ membershipType: 'honorary' })
    const tooLate = await addMember({ membershipStartDate: '2026-06-01' })
    const gone = await addMember({ membershipEndDate: '2025-06-30' })
    const exempt = await addMember({ payment: false })
    const fine = await addMember({ membershipStartDate: '2025-03-01', membershipEndDate: '2025-12-31' })
    const ids = [honorary, honoraryType, tooLate, gone, exempt, fine]
    const plan = await dunning.dryRunFirstNotices(ids, claim)
    expect(Object.fromEntries(plan.skipped.map((s) => [s.memberId, s.reason]))).toEqual({
      [honorary]: 'honorary',
      [honoraryType]: 'honorary',
      [tooLate]: 'notMember',
      [gone]: 'notMember',
      [exempt]: 'exempt',
    })
    expect(plan.count).toBe(1)
    const results = await dunning.sendFirstNotices(ids, claim, signer, plan.hash)
    expect(results.filter((r) => r.status === 'sent').map((r) => r.memberId)).toEqual([fine])
  })

  test('an open or paid case of the semester blocks, paid only until overridden', async () => {
    const id = await addMember()
    const first = await dunning.dryRunFirstNotices([id], claim)
    await dunning.sendFirstNotices([id], claim, signer, first.hash)
    expect((await dunning.dryRunFirstNotices([id], claim)).skipped).toEqual([{ memberId: id, reason: 'duplicate' }])

    const [row] = await db.select().from(schema.dunningCases)
    await dunning.setStatus((row as { id: number }).id, 'paid', operatorUid)
    expect((await dunning.dryRunFirstNotices([id], claim)).skipped).toEqual([{ memberId: id, reason: 'alreadyPaid' }])

    const forced = DunningDryRun.parse({ ...claimInput, overridePaid: true })
    expect((await dunning.dryRunFirstNotices([id], forced)).count).toBe(1)
    // A different semester is unaffected
    const other = DunningDryRun.parse({ ...claimInput, semesters: ['SS 2026'] })
    expect((await dunning.dryRunFirstNotices([id], other)).count).toBe(1)
  })

  test('status transitions: open closes, closed only reopens with a reason', async () => {
    const id = await addMember()
    await dunning.sendFirstNotices([id], claim, signer, hashOf([id]))
    const [row] = await db.select().from(schema.dunningCases)
    const caseId = (row as { id: number }).id
    const statusOf = async (): Promise<string | undefined> =>
      (await db.select().from(schema.dunningCases).where((await import('drizzle-orm')).eq(schema.dunningCases.id, caseId)))[0]?.status

    await expect(dunning.setStatus(caseId, 'open', operatorUid, 'because')).rejects.toMatchObject({ status: 409 })
    await dunning.setStatus(caseId, 'paid', operatorUid)
    expect(await statusOf()).toBe('paid')
    await expect(dunning.setStatus(caseId, 'cancelled', operatorUid)).rejects.toMatchObject({ status: 409 })
    await expect(dunning.setStatus(caseId, 'paid', operatorUid)).rejects.toMatchObject({ status: 409 })
    await expect(dunning.setStatus(caseId, 'open', operatorUid)).rejects.toMatchObject({ status: 400 })
    await dunning.setStatus(caseId, 'open', operatorUid, 'marked paid by mistake')
    expect(await statusOf()).toBe('open')
    await expect(dunning.setStatus(999_999, 'paid', operatorUid)).rejects.toMatchObject({ status: 404 })
  })

  test('the PDF comes from the letter stored at send time', async () => {
    const id = await addMember({ street: 'Alte Strasse' })
    await dunning.sendFirstNotices([id], claim, signer, hashOf([id]))
    const [row] = await db.select().from(schema.dunningCases)
    const caseId = (row as { id: number }).id
    expect(row?.letterSnapshot).toMatchObject({ street: 'Alte Strasse', bankDetails: 'Example e. V.\nIBAN DE00 0000', signerName: 'Vera Vorstand' })

    // Member moves and the bank account changes: the notice stays as sent
    const { eq } = await import('drizzle-orm')
    await db.update(schema.members).set({ street: 'Neue Strasse' }).where(eq(schema.members.id, id))
    process.env['DUNNING_BANK_DETAILS'] = 'Other account'
    try {
      const stored = await dunning.casePdf(caseId)
      expect(stored.rebuilt).toBe(false)
      expect(stored.pdf.length).toBeGreaterThan(100)

      // A case from before snapshots is rebuilt, and says so
      await db.update(schema.dunningCases).set({ letterSnapshot: null }).where(eq(schema.dunningCases.id, caseId))
      expect((await dunning.casePdf(caseId)).rebuilt).toBe(true)
    } finally {
      process.env['DUNNING_BANK_DETAILS'] = 'Example e. V.\\nIBAN DE00 0000'
    }
  })

  describe('notices recorded manually', () => {
    const manual = {
      semesters: ['WS 2025/26'],
      amountCents: 1500,
      stage: 1 as const,
      firstSentOn: '2026-01-10',
      firstDueDate: '2026-01-24',
      channel: 'letter' as const,
    }
    const rows = (): Promise<(typeof schema.dunningCases.$inferSelect)[]> => db.select().from(schema.dunningCases)

    test('stage 1: a normal case without mail, snapshot or PDF', async () => {
      const id = await addMember()
      const caseId = (await dunning.recordManualCase(id, { ...manual, note: 'per Post' }, signer)).id
      expect(sendMail).not.toHaveBeenCalled()
      expect((await rows())[0]).toMatchObject({
        id: caseId,
        origin: 'manual',
        stage: 1,
        status: 'open',
        amountCents: 1500,
        semesterFeeCents: 1500,
        chargebackFeeCents: 0,
        dueDate: '2026-01-24',
        firstDueDate: '2026-01-24',
        firstSentBy: operatorUid,
        signerName: 'Vera Vorstand',
        letterSnapshot: null,
        secondSentAt: null,
        manualChannel: 'letter',
        manualNote: 'per Post',
      })
      expect((await rows())[0]?.firstSentAt?.toISOString().slice(0, 10)).toBe('2026-01-10')
      const listed = (await dunning.listCases('open')) as Array<{ id: number; noticeSent: boolean; origin: string }>
      expect(listed).toMatchObject([{ id: caseId, noticeSent: false, origin: 'manual' }])
      await expect(dunning.casePdf(caseId)).rejects.toMatchObject({ status: 409 })
    })

    test('stage 2: both dates, the due date is the last one; extra charges are split off the fee', async () => {
      const id = await addMember()
      await dunning.recordManualCase(
        id,
        { ...manual, amountCents: 2000, stage: 2, secondSentOn: '2026-02-01', secondDueDate: '2026-02-15' },
        signer
      )
      expect((await rows())[0]).toMatchObject({
        stage: 2,
        dueDate: '2026-02-15',
        firstDueDate: '2026-01-24',
        secondSentBy: operatorUid,
        semesterFeeCents: 1500,
        chargebackFeeCents: 500,
      })
      expect((await rows())[0]?.secondSentAt?.toISOString().slice(0, 10)).toBe('2026-02-01')
    })

    test('inconsistent dates are refused', async () => {
      const id = await addMember()
      const bad = (over: object): Promise<unknown> => dunning.recordManualCase(id, { ...manual, ...over }, signer)
      await expect(bad({ firstSentOn: '2999-01-01', firstDueDate: '2999-02-01' })).rejects.toMatchObject({ status: 400 })
      await expect(bad({ firstDueDate: '2026-01-01' })).rejects.toMatchObject({ status: 400 })
      await expect(bad({ stage: 2 })).rejects.toMatchObject({ status: 400 })
      await expect(bad({ stage: 2, secondSentOn: '2026-01-01', secondDueDate: '2026-02-01' })).rejects.toMatchObject({ status: 400 })
      await expect(bad({ secondSentOn: '2026-02-01' })).rejects.toMatchObject({ status: 400 })
      expect(await rows()).toHaveLength(0)
    })

    test('an unknown member is 404', async () => {
      await expect(dunning.recordManualCase(999_999, manual, signer)).rejects.toMatchObject({ status: 404 })
    })

    test('duplicates: an open or paid case blocks, both ways round', async () => {
      const id = await addMember()
      const caseId = (await dunning.recordManualCase(id, manual, signer)).id
      await expect(dunning.recordManualCase(id, manual, signer)).rejects.toMatchObject({ status: 409 })
      // The normal flow sees the manual case too
      expect((await dunning.dryRunFirstNotices([id], claim)).skipped).toEqual([{ memberId: id, reason: 'duplicate' }])
      await dunning.setStatus(caseId, 'paid', operatorUid)
      await expect(dunning.recordManualCase(id, manual, signer)).rejects.toMatchObject({ status: 409 })
      expect((await dunning.dryRunFirstNotices([id], claim)).skipped).toEqual([{ memberId: id, reason: 'alreadyPaid' }])
      // Another semester is fine
      await dunning.recordManualCase(id, { ...manual, semesters: ['SS 2026'] }, signer)
      // And a normal case blocks a manual one
      const other = await addMember({ emailPrivate: 'other@example.org' })
      await dunning.sendFirstNotices([other], claim, signer, hashOf([other]))
      await expect(dunning.recordManualCase(other, manual, signer)).rejects.toMatchObject({ status: 409 })
    })

    test('the second notice can be sent from Applica after a manual first one, with the normal flow', async () => {
      const id = await addMember()
      const caseId = (await dunning.recordManualCase(id, manual, signer)).id
      expect(sendMail).not.toHaveBeenCalled()
      await dunning.sendSecondNotice(caseId, { dueDate: '2099-01-01' }, signer)
      expect(sendMail).toHaveBeenCalledTimes(1)
      const [row] = await rows()
      expect(row).toMatchObject({ origin: 'manual', stage: 2, dueDate: '2099-01-01', firstDueDate: '2026-01-24' })
      expect(row?.letterSnapshot).toMatchObject({ stage: 2, previousDueDate: '2026-01-24' })
      expect((await dunning.casePdf(caseId)).rebuilt).toBe(false)
      // A stage-2 case has no further notice
      await expect(dunning.sendSecondNotice(caseId, { dueDate: '2099-02-01' }, signer)).rejects.toMatchObject({ status: 409 })
      // Applica sent a notice now: the record is frozen
      await expect(dunning.updateManualCase(caseId, manual, signer)).rejects.toMatchObject({ status: 409 })
      await expect(dunning.deleteManualCase(caseId, operatorUid)).rejects.toMatchObject({ status: 409 })
    })

    test('a first notice that is not due yet gets no second notice', async () => {
      const id = await addMember()
      const caseId = (await dunning.recordManualCase(id, { ...manual, firstSentOn: '2026-01-10', firstDueDate: '2099-01-01' }, signer)).id
      await expect(dunning.sendSecondNotice(caseId, { dueDate: '2099-02-01' }, signer)).rejects.toMatchObject({ status: 409 })
    })

    test('paid, cancelled and reopened like any case', async () => {
      const id = await addMember()
      const caseId = (await dunning.recordManualCase(id, manual, signer)).id
      await dunning.setStatus(caseId, 'paid', operatorUid)
      expect((await rows())[0]).toMatchObject({ status: 'paid', closedBy: operatorUid })
      await dunning.setStatus(caseId, 'open', operatorUid, 'paid by mistake')
      await dunning.setStatus(caseId, 'cancelled', operatorUid)
      expect((await rows())[0]?.status).toBe('cancelled')
      // Cancelled frees the semester again
      await dunning.recordManualCase(id, manual, signer)
    })

    test('correcting: stage, dates and semesters change; the own semesters do not collide; audit logged', async () => {
      const auditModule = await import('../auditLog')
      await auditModule.flushAuditLog()
      await db.delete(schema.auditLog)
      const id = await addMember()
      const caseId = (await dunning.recordManualCase(id, manual, signer)).id
      await dunning.updateManualCase(
        caseId,
        { ...manual, amountCents: 3000, semesters: ['WS 2025/26', 'SS 2026'], stage: 2, secondSentOn: '2026-02-01', secondDueDate: '2026-02-15', channel: 'email' },
        signer
      )
      expect((await rows())[0]).toMatchObject({ stage: 2, amountCents: 3000, manualChannel: 'email', dueDate: '2026-02-15' })
      await dunning.updateManualCase(caseId, manual, signer)
      expect((await rows())[0]).toMatchObject({ stage: 1, secondSentAt: null, secondSentBy: null, amountCents: 1500 })
      await expect(dunning.updateManualCase(999_999, manual, signer)).rejects.toMatchObject({ status: 404 })

      // A second case may not be corrected onto the first one's semester
      const second = (await dunning.recordManualCase(id, { ...manual, semesters: ['SS 2026'] }, signer)).id
      await expect(dunning.updateManualCase(second, manual, signer)).rejects.toMatchObject({ status: 409 })

      await dunning.deleteManualCase(caseId, operatorUid)
      expect((await rows()).map((r) => r.id)).toEqual([second])
      await auditModule.flushAuditLog()
      const actions = (await db.select().from(schema.auditLog)).map((r) => r.action).sort()
      expect(actions).toEqual([
        'DUNNING_MANUAL_DELETED',
        'DUNNING_MANUAL_RECORDED',
        'DUNNING_MANUAL_RECORDED',
        'DUNNING_MANUAL_UPDATED',
        'DUNNING_MANUAL_UPDATED',
      ])
      await db.delete(schema.auditLog)
    })

    test('a closed manual case is neither corrected nor deleted until reopened', async () => {
      const id = await addMember()
      const caseId = (await dunning.recordManualCase(id, manual, signer)).id
      for (const status of ['paid', 'cancelled'] as const) {
        await dunning.setStatus(caseId, status, operatorUid)
        await expect(dunning.updateManualCase(caseId, manual, signer)).rejects.toMatchObject({ status: 409 })
        await expect(dunning.deleteManualCase(caseId, operatorUid)).rejects.toMatchObject({ status: 409 })
        await dunning.setStatus(caseId, 'open', operatorUid, 'reopened for test')
      }
      await dunning.deleteManualCase(caseId, operatorUid)
      expect(await rows()).toHaveLength(0)
    })

    test('honorary, exempt and not-yet-members are recorded with warnings, also in the audit log', async () => {
      const auditModule = await import('../auditLog')
      await auditModule.flushAuditLog()
      await db.delete(schema.auditLog)
      const honorary = await addMember({ isHonoraryMember: true })
      const exempt = await addMember({ payment: false })
      const late = await addMember({ membershipStartDate: '2026-06-01' })
      const fine = await addMember()
      expect((await dunning.recordManualCase(honorary, manual, signer)).warnings).toEqual(['honorary'])
      expect((await dunning.recordManualCase(exempt, manual, signer)).warnings).toEqual(['exempt'])
      const recorded = await dunning.recordManualCase(late, manual, signer)
      expect(recorded.warnings).toEqual(['notMember'])
      expect((await dunning.recordManualCase(fine, manual, signer)).warnings).toEqual([])
      expect((await dunning.updateManualCase(recorded.id, manual, signer)).warnings).toEqual(['notMember'])
      expect(await rows()).toHaveLength(4)
      await auditModule.flushAuditLog()
      const logged = (await db.select().from(schema.auditLog)).map((r) => (r.details as { warnings?: string[] }).warnings)
      expect(logged.filter((w) => w?.length).length).toBe(4)
      await db.delete(schema.auditLog)
    })

    test('the amount is split over several semesters, the remainder goes to the charges', async () => {
      const id = await addMember()
      // 3 semesters, 40.00 EUR: below 3 x 15.00, so 13.33 per semester and 0.01 left over
      await dunning.recordManualCase(id, { ...manual, semesters: ['WS 2024/25', 'SS 2025', 'WS 2025/26'], amountCents: 4000 }, signer)
      // 3 semesters, 50.00 EUR: above 3 x 15.00, the fee stays and 5.00 are extra
      const other = await addMember({ emailPrivate: 'o@example.org' })
      await dunning.recordManualCase(other, { ...manual, semesters: ['WS 2024/25', 'SS 2025', 'WS 2025/26'], amountCents: 5000 }, signer)
      const [a, b] = await rows()
      expect(a).toMatchObject({ amountCents: 4000, semesterFeeCents: 1333, chargebackFeeCents: 1 })
      expect(b).toMatchObject({ amountCents: 5000, semesterFeeCents: 1500, chargebackFeeCents: 500 })
      for (const r of [a, b]) expect(r!.semesterFeeCents * 3 + r!.chargebackFeeCents).toBe(r!.amountCents)
    })

    test('only manual cases can be corrected or deleted', async () => {
      const id = await addMember()
      await dunning.sendFirstNotices([id], claim, signer, hashOf([id]))
      const [row] = await rows()
      const caseId = (row as { id: number }).id
      await expect(dunning.updateManualCase(caseId, manual, signer)).rejects.toMatchObject({ status: 409 })
      await expect(dunning.deleteManualCase(caseId, operatorUid)).rejects.toMatchObject({ status: 409 })
      expect(await rows()).toHaveLength(1)
    })
  })
})
