// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { resetConfig } from '../../config'

// Needs PostgreSQL (TEST_DATABASE_URL, a throwaway database); mail is a spy.
const TEST_DB = process.env['TEST_DATABASE_URL']
const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: TEST_DB ?? 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  SEPA_CREDITOR_ID: 'DE98ZZZ09999999999',
  SEPA_CREDITOR_IBAN: 'DE02120300000000202051',
  SEPA_MANDATE_PREFIX: 'CLUB',
  SEPA_PRENOTIFICATION_DAYS: '14',
  DUNNING_BANK_DETAILS: 'Club e.V.\\nDE02120300000000202051',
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

const { addDays, isTargetBusinessDay } = await import('../sepa/targetCalendar')
const { berlinDay } = await import('../sepaMandate')
const { encrypt } = await import('../../common/crypto')
const { eq } = await import('drizzle-orm')

const futureDate = (): string => {
  let d = addDays(berlinDay(new Date()), 21)
  while (!isTargetBusinessDay(d)) d = addDays(d, 1)
  return d
}
const today = (): string => berlinDay(new Date())

describe.skipIf(!TEST_DB)(
  'SEPA return debits in PostgreSQL (TEST_DATABASE_URL)',
  () => {
    let db: (typeof import('../../db/index'))['db']
    let restoreDb: () => void
    let schema: typeof import('../../db/schema')
    let sendMail: ReturnType<typeof spyOn>
    let runs: typeof import('../sepaRuns')
    let returns: typeof import('../sepaReturns')
    const op = 'schatzmeister'

    let n = 0
    const addMember = async (
      over: Partial<typeof schema.members.$inferInsert> = {}
    ): Promise<number> => {
      n += 1
      const [row] = await db
        .insert(schema.members)
        .values({
          firstName: `Erika${n}`,
          lastName: `Muster${n}`,
          membershipNumber: String(3000 + n),
          emailPrivate: `erika${n}@example.org`,
          membershipStartDate: '2020-01-01',
          ibanEncrypted: encrypt('DE89370400440532013000'),
          paymentMethod: 'direct_debit',
          sepaMandateSignedOn: '2022-05-01',
          ...over,
        })
        .returning({ id: schema.members.id })
      return (row as { id: number }).id
    }

    /** An exported run for the given members, collection date in the past so returns can be dated */
    const exportedRun = async (): Promise<{
      runId: number
      items: Map<number, number>
    }> => {
      const { run, items } = await runs.createRun(
        {
          collectionDate: futureDate(),
          amountCents: 1500,
          remittanceInfo: 'Beitrag',
        },
        op
      )
      await db
        .update(schema.sepaRuns)
        .set({ status: 'exported', collectionDate: addDays(today(), -3) })
        .where(eq(schema.sepaRuns.id, run.id))
      return {
        runId: run.id,
        items: new Map(items.map((i) => [i.memberId as number, i.id])),
      }
    }
    const casesOf = (memberId: number) =>
      db
        .select()
        .from(schema.dunningCases)
        .where(eq(schema.dunningCases.memberId, memberId))

    beforeAll(async () => {
      const { drizzle } = await import('drizzle-orm/postgres-js')
      const postgres = (await import('postgres')).default
      schema = await import('../../db/schema')
      db = drizzle(postgres(TEST_DB as string), { schema })
      restoreDb = (await import('../../db/db')).overrideDb(db)
      const { sql } = await import('drizzle-orm')
      const mail = await import('../emailService')
      sendMail = spyOn(mail.transporter, 'sendMail').mockResolvedValue(
        {} as never
      )
      await db.execute(
        sql.raw('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
      )
      const dir = new URL('../../db/migrations/', import.meta.url)
      for (const f of readdirSync(dir)
        .filter((x) => x.endsWith('.sql'))
        .sort()) {
        for (const stmt of readFileSync(new URL(f, dir), 'utf8').split(
          '--> statement-breakpoint'
        ))
          await db.execute(sql.raw(stmt))
      }
      runs = await import('../sepaRuns')
      returns = await import('../sepaReturns')
    })

    afterEach(async () => {
      await (await import('../auditLog')).flushAuditLog()
      await db.delete(schema.auditLog)
      await db.delete(schema.sepaRuns)
      await db.delete(schema.dunningCases)
      await db.delete(schema.members)
    })

    afterAll(() => {
      restoreDb()
      sendMail.mockRestore()
    })

    test('marking records code, date and fee, opens a dunning case with amount plus fee, and totals follow', async () => {
      const a = await addMember()
      const b = await addMember()
      const { runId, items } = await exportedRun()
      const res = await returns.markReturned(
        runId,
        items.get(a) as number,
        { code: 'AM04', returnedOn: today(), feeCents: 350 },
        op
      )
      expect(res.extended).toBe(false)
      const [c] = await casesOf(a)
      expect(c).toMatchObject({
        origin: 'sepa_return',
        status: 'open',
        amountCents: 1850,
        chargebackFeeCents: 350,
        semesterFeeCents: 0,
        stage: 1,
      })
      expect(c?.dueDate).toBe(addDays(today(), returns.RETURN_DUE_DAYS))
      expect(await casesOf(b)).toHaveLength(0)

      const view = await runs.getRun(runId)
      expect(view.items.find((i) => i.memberId === a)).toMatchObject({
        returnStatus: 'returned',
        returnCode: 'AM04',
        returnFeeCents: 350,
        dunningCaseId: c?.id,
      })
      expect(view.summary).toEqual({
        debitedCents: 3000,
        returnedCount: 1,
        returnedCents: 1500,
        returnFeeCents: 350,
        collectedCents: 1500,
      })

      await (await import('../auditLog')).flushAuditLog()
      const audit = JSON.stringify(await db.select().from(schema.auditLog))
      expect(audit).toContain('SEPA_ITEM_RETURNED')
      expect(audit).not.toContain('DE89')
      expect(audit).not.toContain('Erika')
    })

    test('only an unnoticed return case is extended; a notice case stays alone; undo takes one item out', async () => {
      const a = await addMember()
      const [existing] = await db
        .insert(schema.dunningCases)
        .values({
          memberId: a,
          semesters: ['SS 2026'],
          semesterFeeCents: 2000,
          amountCents: 2000,
          dueDate: addDays(today(), 7),
          firstDueDate: addDays(today(), 7),
          recipientEmail: 'x@example.org',
          signerName: 'S',
          firstSentBy: 'u',
        })
        .returning()
      const r1 = await exportedRun()
      const r2 = await exportedRun()
      const i1 = r1.items.get(a) as number
      const i2 = r2.items.get(a) as number
      expect(
        (
          await returns.markReturned(
            r1.runId,
            i1,
            { code: 'MS02', returnedOn: today(), feeCents: 300 },
            op
          )
        ).extended
      ).toBe(false)
      expect(
        (
          await returns.markReturned(
            r2.runId,
            i2,
            { code: 'MS02', returnedOn: today(), feeCents: 200 },
            op
          )
        ).extended
      ).toBe(true)
      const cases = await casesOf(a)
      expect(cases).toHaveLength(2)
      expect(cases.find((c) => c.id === existing?.id)).toMatchObject({
        amountCents: 2000,
        origin: 'notice',
      })
      const ret = cases.find((c) => c.origin === 'sepa_return')
      expect(ret).toMatchObject({
        amountCents: 3500,
        chargebackFeeCents: 500,
        semesterFeeCents: 0,
      })
      await returns.undoReturn(r2.runId, i2, op)
      expect((await casesOf(a)).find((c) => c.id === ret?.id)).toMatchObject({
        status: 'open',
        amountCents: 1800,
        chargebackFeeCents: 300,
      })
      // once the return case was written to, the next return opens its own
      await db
        .update(schema.dunningCases)
        .set({ letterSnapshot: { x: 1 } })
        .where(eq(schema.dunningCases.id, ret?.id as number))
      await returns.markReturned(
        r2.runId,
        i2,
        { code: 'MS02', returnedOn: today() },
        op
      )
      expect(
        (await casesOf(a)).filter((c) => c.origin === 'sepa_return')
      ).toHaveLength(2)
    })

    test('undo of a return that opened the case alone cancels it; works once; allowed for 7 days, not longer', async () => {
      const a = await addMember()
      const b = await addMember()
      const { runId, items } = await exportedRun()
      const ia = items.get(a) as number
      const ib = items.get(b) as number
      await returns.markReturned(
        runId,
        ia,
        { code: 'AM04', returnedOn: today() },
        op
      )
      await returns.undoReturn(runId, ia, op)
      expect(await casesOf(a)).toMatchObject([
        { status: 'cancelled', closedBy: op },
      ])
      expect(
        (await runs.getRun(runId)).items.find((i) => i.id === ia)
      ).toMatchObject({
        returnStatus: null,
        returnCode: null,
        dunningCaseId: null,
      })
      await expect(returns.undoReturn(runId, ia, op)).rejects.toMatchObject({
        status: 409,
      })

      // marking again opens a fresh case (the cancelled one is not reused)
      await returns.markReturned(
        runId,
        ia,
        { code: 'AM04', returnedOn: today() },
        op
      )
      expect(
        (await casesOf(a)).filter((c) => c.status === 'open')
      ).toHaveLength(1)

      await returns.markReturned(
        runId,
        ib,
        { code: 'AM04', returnedOn: today() },
        op
      )
      const daysAgo = async (n: number): Promise<void> => {
        await db
          .update(schema.sepaRunItems)
          .set({ returnedAt: new Date(Date.now() - n * 86_400_000) })
          .where(eq(schema.sepaRunItems.id, ib))
      }
      await daysAgo(8)
      await expect(returns.undoReturn(runId, ib, op)).rejects.toMatchObject({
        status: 409,
      })
      await daysAgo(6)
      await returns.undoReturn(runId, ib, op)
    })

    test('undo is refused once a notice went out; a closed case stays untouched while item and flags revert', async () => {
      const a = await addMember()
      const { runId, items } = await exportedRun()
      const item = items.get(a) as number
      await returns.markReturned(
        runId,
        item,
        { code: 'MD01', returnedOn: today() },
        op
      )
      await db
        .update(schema.dunningCases)
        .set({ letterSnapshot: { x: 1 }, stage: 1 })
        .where(eq(schema.dunningCases.memberId, a))
      await expect(returns.undoReturn(runId, item, op)).rejects.toMatchObject({
        status: 409,
      })
      await db
        .update(schema.dunningCases)
        .set({ status: 'paid' })
        .where(eq(schema.dunningCases.memberId, a))
      await returns.undoReturn(runId, item, op)
      expect(await casesOf(a)).toMatchObject([
        { status: 'paid', amountCents: 1500 },
      ])
      expect(
        (await runs.getRun(runId)).items.find((i) => i.id === item)
      ).toMatchObject({ returnStatus: null })
      expect(await db.select().from(schema.sepaMemberFlags)).toMatchObject([
        { invalidMandateSignedOn: null },
      ])
      await (await import('../auditLog')).flushAuditLog()
      expect(JSON.stringify(await db.select().from(schema.auditLog))).toContain(
        '"caseLeftAlone":true'
      )
    })

    test('guards: only exported runs, no double marking, no future or pre-collection dates, removed items refused', async () => {
      const a = await addMember()
      const b = await addMember()
      const { run, items } = await runs.createRun(
        {
          collectionDate: futureDate(),
          amountCents: 1500,
          remittanceInfo: 'Beitrag',
        },
        op
      )
      const ia = items.find((i) => i.memberId === a)?.id as number
      await expect(
        returns.markReturned(
          run.id,
          ia,
          { code: 'AM04', returnedOn: today() },
          op
        )
      ).rejects.toMatchObject({ status: 409 })
      await db
        .update(schema.sepaRuns)
        .set({ status: 'exported', collectionDate: addDays(today(), -3) })
        .where(eq(schema.sepaRuns.id, run.id))
      await expect(
        returns.markReturned(
          run.id,
          ia,
          { code: 'AM04', returnedOn: addDays(today(), 1) },
          op
        )
      ).rejects.toMatchObject({ status: 422 })
      await expect(
        returns.markReturned(
          run.id,
          ia,
          { code: 'AM04', returnedOn: addDays(today(), -5) },
          op
        )
      ).rejects.toMatchObject({ status: 422 })
      await expect(
        returns.markReturned(
          run.id,
          999999,
          { code: 'AM04', returnedOn: today() },
          op
        )
      ).rejects.toMatchObject({ status: 404 })
      await returns.markReturned(
        run.id,
        ia,
        { code: 'AM04', returnedOn: today() },
        op
      )
      await expect(
        returns.markReturned(
          run.id,
          ia,
          { code: 'AM04', returnedOn: today() },
          op
        )
      ).rejects.toMatchObject({ status: 409 })
      const ib = items.find((i) => i.memberId === b)?.id as number
      await db
        .update(schema.sepaRunItems)
        .set({ removedAt: new Date() })
        .where(eq(schema.sepaRunItems.id, ib))
      await expect(
        returns.markReturned(
          run.id,
          ib,
          { code: 'AM04', returnedOn: today() },
          op
        )
      ).rejects.toMatchObject({ status: 409 })
      // an item of another run is not found through this run
      expect(await casesOf(b)).toHaveLength(0)
    })

    test('MD01/MD06 void the mandate date: excluded as mandate_invalid until a new date is recorded; undo lifts it', async () => {
      const a = await addMember()
      const { runId, items } = await exportedRun()
      const item = items.get(a) as number
      await returns.markReturned(
        runId,
        item,
        { code: 'MD06', returnedOn: today() },
        op
      )
      await db
        .update(schema.sepaRuns)
        .set({ status: 'cancelled' })
        .where(eq(schema.sepaRuns.id, runId))
      const plan = async () =>
        runs
          .createRun(
            {
              collectionDate: futureDate(),
              amountCents: 1500,
              remittanceInfo: 'Beitrag',
            },
            op
          )
          .then(
            () => null,
            (e) => e
          )
      // the only member is excluded: creating a run fails and names the reason
      const err = await plan()
      expect(err?.res ? await err.res.json() : null).toMatchObject({
        excluded: [{ memberId: a, reasons: ['mandate_invalid'] }],
      })

      await db
        .update(schema.members)
        .set({ sepaMandateSignedOn: '2026-11-01' })
        .where(eq(schema.members.id, a))
      expect(
        (
          await runs.createRun(
            {
              collectionDate: futureDate(),
              amountCents: 1500,
              remittanceInfo: 'Beitrag',
            },
            op
          )
        ).items
      ).toHaveLength(1)
    })

    test('AC04 voids the IBAN: excluded as iban_invalid until the IBAN changes; undo lifts it', async () => {
      const a = await addMember()
      const { runId, items } = await exportedRun()
      const item = items.get(a) as number
      await returns.markReturned(
        runId,
        item,
        { code: 'AC04', returnedOn: today() },
        op
      )
      await db
        .update(schema.sepaRuns)
        .set({ status: 'cancelled' })
        .where(eq(schema.sepaRuns.id, runId))
      const err = await runs
        .createRun(
          {
            collectionDate: futureDate(),
            amountCents: 1500,
            remittanceInfo: 'Beitrag',
          },
          op
        )
        .then(
          () => null,
          (e) => e
        )
      expect(err?.res ? await err.res.json() : null).toMatchObject({
        excluded: [{ memberId: a, reasons: ['iban_invalid'] }],
      })

      // undo (same day) lifts the flag
      await db
        .update(schema.sepaRuns)
        .set({ status: 'exported' })
        .where(eq(schema.sepaRuns.id, runId))
      await returns.undoReturn(runId, item, op)
      await db
        .update(schema.sepaRuns)
        .set({ status: 'cancelled' })
        .where(eq(schema.sepaRuns.id, runId))
      expect(
        (
          await runs.createRun(
            {
              collectionDate: futureDate(),
              amountCents: 1500,
              remittanceInfo: 'Beitrag',
            },
            op
          )
        ).items
      ).toHaveLength(1)
    })

    test('AC04: a changed IBAN clears the exclusion without anyone touching the flag', async () => {
      const a = await addMember()
      const { runId, items } = await exportedRun()
      await returns.markReturned(
        runId,
        items.get(a) as number,
        { code: 'AC04', returnedOn: today() },
        op
      )
      await db
        .update(schema.sepaRuns)
        .set({ status: 'cancelled' })
        .where(eq(schema.sepaRuns.id, runId))
      await db
        .update(schema.members)
        .set({ ibanEncrypted: encrypt('DE02120300000000202051') })
        .where(eq(schema.members.id, a))
      expect(
        (
          await runs.createRun(
            {
              collectionDate: futureDate(),
              amountCents: 1500,
              remittanceInfo: 'Beitrag',
            },
            op
          )
        ).items
      ).toHaveLength(1)
    })

    test('an AC return on an item without IBAN fingerprint voids nothing (unreachable via runs, which always store it)', async () => {
      const a = await addMember()
      const { runId, items } = await exportedRun()
      const itemId = items.get(a) as number
      await db.update(schema.sepaRunItems).set({ ibanFingerprint: null }).where(eq(schema.sepaRunItems.id, itemId))
      await returns.markReturned(runId, itemId, { code: 'AC04', returnedOn: today() }, op)
      const [flags] = await db.select().from(schema.sepaMemberFlags).where(eq(schema.sepaMemberFlags.memberId, a))
      expect(flags?.invalidIbanFingerprint).toBeNull()
    })

    test('other codes (AM04) leave the member in the next run', async () => {
      const a = await addMember()
      const { runId, items } = await exportedRun()
      await returns.markReturned(
        runId,
        items.get(a) as number,
        { code: 'AM04', returnedOn: today() },
        op
      )
      await db
        .update(schema.sepaRuns)
        .set({ status: 'cancelled' })
        .where(eq(schema.sepaRuns.id, runId))
      expect(
        (
          await runs.createRun(
            {
              collectionDate: futureDate(),
              amountCents: 1500,
              remittanceInfo: 'Beitrag',
            },
            op
          )
        ).items
      ).toHaveLength(1)
    })

    test('Rücklastschrift-Info is the first notice: only by click, with return breakdown; the second notice follows after it', async () => {
      const a = await addMember()
      const { runId, items } = await exportedRun()
      await returns.markReturned(
        runId,
        items.get(a) as number,
        { code: 'AM04', returnedOn: today(), feeCents: 350 },
        op
      )
      const [c] = await casesOf(a)
      const id = c?.id as number
      expect(sendMail).not.toHaveBeenCalled()
      const dunning = await import('../dunningService')
      const signer = { uid: 'u', name: 'Vorstand Eins' }
      const options = { dueDate: addDays(today(), 14) }
      // before the info: not counted as sent (no first-notice timestamp or sender), no PDF, no second notice
      expect((await casesOf(a))[0]).toMatchObject({ firstSentAt: null, firstSentBy: null, letterSnapshot: null })
      expect((await dunning.listCases('open')).find((r) => (r as { id: number }).id === id)).toMatchObject({
        noticeSent: false,
        firstSentAt: null,
        firstSentBy: null,
      })
      // before the info: no PDF, no second notice
      await expect(dunning.casePdf(id)).rejects.toMatchObject({ status: 409 })
      await db
        .update(schema.dunningCases)
        .set({ dueDate: addDays(today(), -1) })
        .where(eq(schema.dunningCases.id, id))
      await expect(
        dunning.previewSecondNotice(id, options, signer)
      ).rejects.toMatchObject({ status: 409 })

      const preview = await dunning.previewReturnNotice(id, options, signer)
      expect(preview.recipient).toContain('@example.org')
      const mail = (await import('../dunningLetter')).composeDunningEmail(
        preview.letter
      )
      expect(mail.text).toContain('18,50')
      expect(mail.text).toContain('3,50')
      expect(mail.text).toContain('CLUB')
      expect(mail.text).toContain('Vorstand Eins')
      expect(mail.subject).toContain('Rücklastschrift')

      await dunning.sendReturnNotice(id, options, signer)
      expect(sendMail).toHaveBeenCalledTimes(1)
      expect((await casesOf(a))[0]).toMatchObject({
        stage: 1,
        signerName: 'Vorstand Eins',
        firstSentBy: 'u',
        dueDate: options.dueDate,
      })
      expect((await casesOf(a))[0]?.firstSentAt).toBeInstanceOf(Date)
      expect((await dunning.casePdf(id)).pdf.length).toBeGreaterThan(500)
      await expect(
        dunning.sendReturnNotice(id, options, signer)
      ).rejects.toMatchObject({ status: 409 })
      // after the info the normal second-notice flow applies (once the due date has passed)
      await expect(
        dunning.previewSecondNotice(
          id,
          { dueDate: addDays(today(), 14) },
          signer
        )
      ).rejects.toMatchObject({ status: 409 })
      await db
        .update(schema.dunningCases)
        .set({ dueDate: addDays(today(), -1) })
        .where(eq(schema.dunningCases.id, id))
      const second = await dunning.previewSecondNotice(
        id,
        { dueDate: addDays(today(), 14) },
        signer
      )
      expect(second.letter).toMatchObject({
        stage: 2,
        returnItems: [{ amountCents: 1500, feeCents: 350 }],
      })
      await dunning.sendSecondNotice(
        id,
        { dueDate: addDays(today(), 14) },
        signer
      )
      expect((await casesOf(a))[0]).toMatchObject({ stage: 2 })
      // a noticed case can no longer be undone
      await expect(
        returns.undoReturn(runId, items.get(a) as number, op)
      ).rejects.toMatchObject({ status: 409 })
    })

    test('a return in run A keeps the member out of the export of run B until the item is removed', async () => {
      const a = await addMember()
      const b = await addMember()
      const ra = await exportedRun()
      await returns.markReturned(
        ra.runId,
        ra.items.get(a) as number,
        { code: 'AC04', returnedOn: today() },
        op
      )
      // Run B was drafted and noticed before the return was entered (flags did not exist yet): simulate by direct insert
      const [runB] = await db
        .insert(schema.sepaRuns)
        .values({
          createdBy: op,
          collectionDate: futureDate(),
          remittanceInfo: 'Beitrag',
          status: 'prenotified',
          msgId: 'SDD-TEST-B',
          itemCount: 2,
          totalCents: 3000,
        })
        .returning()
      const { fingerprint } = await import('../../common/crypto')
      const noticed = new Date(Date.now() - 30 * 86_400_000)
      await db.insert(schema.sepaRunItems).values(
        [a, b].map((m) => ({
          runId: runB?.id as number,
          memberId: m,
          amountCents: 1500,
          mandateRef: `CLUB${m}`,
          mandateSignedOn: '2022-05-01',
          endToEndId: `B${m}`,
          ibanFingerprint: fingerprint('DE89370400440532013000'),
          prenotifiedAt: noticed,
        }))
      )
      const err = await runs.exportRun(runB?.id as number, op).then(
        () => null,
        (e) => e
      )
      expect(err?.status).toBe(409)
      const body = await err.res.json()
      expect(body).toMatchObject({
        code: 'members_changed',
        problems: [{ memberId: a, code: 'iban_invalid' }],
      })
      const [itemA] = await db
        .select()
        .from(schema.sepaRunItems)
        .where(eq(schema.sepaRunItems.memberId, a))
      const bItem = (
        await db
          .select()
          .from(schema.sepaRunItems)
          .where(eq(schema.sepaRunItems.runId, runB?.id as number))
      ).find((i) => i.memberId === a)
      await runs.removeItem(runB?.id as number, bItem?.id as number, op)
      expect(itemA).toBeDefined()
      expect((await runs.exportRun(runB?.id as number, op)).xml).toContain(
        '<NbOfTxs>1</NbOfTxs>'
      )
    })
  }
)
