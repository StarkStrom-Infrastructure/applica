// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test'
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

const { addDays } = await import('../sepa/targetCalendar')
const { berlinDay } = await import('../sepaMandate')
const { encrypt } = await import('../../common/crypto')
const { eq } = await import('drizzle-orm')

/** First TARGET business day at least 14 days ahead (+ a week of slack for the tests) */
const { isTargetBusinessDay } = await import('../sepa/targetCalendar')
const futureDate = (extra = 0): string => {
  let d = addDays(berlinDay(new Date()), 21 + extra)
  while (!isTargetBusinessDay(d)) d = addDays(d, 1)
  return d
}

describe.skipIf(!TEST_DB)('SEPA runs in PostgreSQL (TEST_DATABASE_URL)', () => {
  let db: typeof import('../../db/index')['db']
  let restoreDb: () => void
  let schema: typeof import('../../db/schema')
  let sendMail: ReturnType<typeof spyOn>
  let runs: typeof import('../sepaRuns')
  const op = 'schatzmeister'
  const create = (over: Partial<Parameters<typeof runs.createRun>[0]> = {}) =>
    runs.createRun({ collectionDate: futureDate(), amountCents: 1500, remittanceInfo: 'Mitgliedsbeitrag', ...over }, op)

  let n = 0
  const addMember = async (over: Partial<typeof schema.members.$inferInsert> = {}): Promise<number> => {
    n += 1
    const [row] = await db
      .insert(schema.members)
      .values({
        firstName: `Erika${n}`,
        lastName: `Muster${n}`,
        membershipNumber: String(2000 + n),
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
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      for (const stmt of readFileSync(new URL(f, dir), 'utf8').split('--> statement-breakpoint')) await db.execute(sql.raw(stmt))
    }
    runs = await import('../sepaRuns')
  })

  afterEach(async () => {
    sendMail.mockClear()
    sendMail.mockResolvedValue({} as never)
    await (await import('../auditLog')).flushAuditLog()
    await db.delete(schema.auditLog)
    await db.delete(schema.sepaRuns)
    await db.delete(schema.members)
  })

  afterAll(() => {
    restoreDb()
    sendMail.mockRestore()
  })

  test('a draft takes the eligible members and names the excluded ones with their reasons', async () => {
    const ok = await addMember()
    const noMandate = await addMember({ sepaMandateSignedOn: null })
    const badIban = await addMember({ ibanEncrypted: encrypt('DE00123456780000000000') })
    await addMember({ paymentMethod: 'transfer' })
    await addMember({ membershipEndDate: '2020-06-01' })
    const { run, items, excluded } = await create()
    expect(run).toMatchObject({ status: 'draft', itemCount: 1, totalCents: 1500 })
    expect(run.msgId).toMatch(/^SDD-\d{8}-\d+$/)
    expect(items).toMatchObject([{ memberId: ok, amountCents: 1500, mandateSignedOn: '2022-05-01' }])
    expect(items[0]?.mandateRef).toMatch(/^CLUB\d+$/)
    expect(excluded.map((e) => [e.memberId, e.reasons, e.name.startsWith('Erika')])).toEqual(
      expect.arrayContaining([[noMandate, ['no_mandate_date'], true], [badIban, ['invalid_iban'], true]])
    )
    expect(excluded).toHaveLength(2)
  })

  test('the collection date needs the lead time and a TARGET business day', async () => {
    await addMember()
    const tooSoon = addDays(berlinDay(new Date()), 3)
    await expect(create({ collectionDate: tooSoon })).rejects.toMatchObject({ status: 422 })
    let saturday = addDays(berlinDay(new Date()), 21)
    while (new Date(`${saturday}T00:00:00Z`).getUTCDay() !== 6) saturday = addDays(saturday, 1)
    await expect(create({ collectionDate: saturday })).rejects.toMatchObject({ status: 422 })
  })

  test('without a member to debit there is no run', async () => {
    await addMember({ iban: undefined, ibanEncrypted: null } as never)
    await expect(create()).rejects.toMatchObject({ status: 409 })
    expect(await db.select().from(schema.sepaRuns)).toHaveLength(0)
  })

  test('amount, date and text can change in a draft, items can be removed; totals follow', async () => {
    await addMember()
    await addMember()
    const { run, items } = await create()
    const changed = await runs.updateRun(run.id, { amountCents: 2000, remittanceInfo: 'Beitrag' }, op)
    expect(changed.run).toMatchObject({ itemCount: 2, totalCents: 4000, remittanceInfo: 'Beitrag' })
    const moved = futureDate(7)
    expect((await runs.updateRun(run.id, { collectionDate: moved }, op)).run.collectionDate).toBe(moved)
    await expect(runs.updateRun(run.id, { collectionDate: addDays(berlinDay(new Date()), 2) }, op)).rejects.toMatchObject({ status: 422 })
    const after = await runs.removeItem(run.id, (items[0] as { id: number }).id, op)
    expect(after.run).toMatchObject({ itemCount: 1, totalCents: 2000 })
  })

  test('the amount alone can be changed', async () => {
    await addMember()
    const { run } = await create()
    expect((await runs.updateRun(run.id, { amountCents: 2500 }, op)).run.totalCents).toBe(2500)
  })

  test('every download of the file is in the audit log, not only the first', async () => {
    await addMember()
    const { run } = await create()
    await runs.processPrenotifications(run.id, op, 0)
    await runs.exportRun(run.id, op)
    await runs.exportRun(run.id, op)
    await (await import('../auditLog')).flushAuditLog()
    const rows = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, 'SEPA_RUN_EXPORTED'))
    expect(rows).toHaveLength(2)
  })

  const send = (id: number) => runs.processPrenotifications(id, op, 0)
  const itemsOf = async (id: number) => (await runs.getRun(id)).items
  test('prenotifications are sent once per item, the run becomes prenotified, the mail has the required content', async () => {
    await addMember()
    await addMember()
    const { run } = await create()
    expect(await send(run.id)).toEqual({ sent: 2, failed: 0 })
    expect((await runs.getRun(run.id)).run.status).toBe('prenotified')
    expect(sendMail).toHaveBeenCalledTimes(2)
    const mail = sendMail.mock.calls[0]?.[0] as { text: string }
    expect(mail.text).toContain('CLUB')
    expect(mail.text).toContain('15,00 EUR')
    expect(mail.text).toContain('DE98ZZZ09999999999')
    expect(mail.text).toContain(run.collectionDate.split('-').reverse().join('.'))
    expect(mail.text).not.toContain('DE89370400440532013000')
    expect(await send(run.id)).toEqual({ sent: 0, failed: 0 })
    expect(sendMail).toHaveBeenCalledTimes(2)
  })

  test('an edit between two mails is what the next notice states', async () => {
    await addMember()
    await addMember()
    const { run } = await create()
    // The first mail fails: nobody is notified, so the draft may still be edited while the worker pauses
    sendMail.mockRejectedValueOnce(new Error('smtp down'))
    const job = runs.processPrenotifications(run.id, op, 500)
    for (let i = 0; i < 100 && !(await itemsOf(run.id)).some((x) => x.prenotificationError); i++) await Bun.sleep(5)
    await runs.updateRun(run.id, { amountCents: 2000 }, op)
    expect(await job).toEqual({ sent: 1, failed: 1 })
    expect((sendMail.mock.calls[1]?.[0] as { text: string }).text).toContain('20,00 EUR')
  })

  test('parallel workers do not mail an item twice (one worker per run)', async () => {
    await addMember()
    const { run } = await create()
    const results = await Promise.all([send(run.id), send(run.id)])
    expect(results.filter((r) => r === null)).toHaveLength(1)
    expect(sendMail).toHaveBeenCalledTimes(1)
  })

  test('start returns at once, the worker finishes in the background', async () => {
    await addMember()
    const { run } = await create()
    expect(await runs.startPrenotifications(run.id, op, 0)).toEqual({ started: true })
    // The worker releases its lock only after the status has changed
    const busy = async (): Promise<boolean> => {
      const state = (await runs.getRun(run.id)).run
      return state.status !== 'prenotified' || state.prenotifying
    }
    for (let i = 0; i < 50 && (await busy()); i++) await Bun.sleep(50)
    expect((await runs.getRun(run.id)).run).toMatchObject({ status: 'prenotified', prenotifying: false })
  })

  test('a failed mail keeps the run a draft, records the error class and is retried', async () => {
    await addMember()
    await addMember()
    const { run } = await create()
    sendMail.mockRejectedValueOnce(new Error('smtp down'))
    expect(await send(run.id)).toEqual({ sent: 1, failed: 1 })
    const state = await runs.getRun(run.id)
    expect(state.run.status).toBe('draft')
    expect(state.items.map((i) => i.prenotificationError).sort()).toEqual([null, 'send_failed'])
    await expect(runs.exportRun(run.id, op)).rejects.toMatchObject({ status: 409 })
    expect(await send(run.id)).toEqual({ sent: 1, failed: 0 })
    expect((await runs.getRun(run.id)).run.status).toBe('prenotified')
    expect(sendMail).toHaveBeenCalledTimes(3)
  })

  test('crash safety: a claim without a sent mail is not a notice, and a stale claim is taken over', async () => {
    await addMember()
    const { run } = await create()
    const [item] = await itemsOf(run.id)
    // A worker died after claiming: the claim is fresh, so nothing is sent and nothing counts as notified
    await db.update(schema.sepaRunItems).set({ prenotifyClaimedAt: new Date() }).where(eq(schema.sepaRunItems.id, (item as { id: number }).id))
    expect(await send(run.id)).toEqual({ sent: 0, failed: 0 })
    expect((await runs.getRun(run.id)).run.status).toBe('draft')
    await expect(runs.updateRun(run.id, { amountCents: 1 }, op)).rejects.toMatchObject({ status: 409 })
    // Five minutes later the claim is stale: the item is sent
    await db.update(schema.sepaRunItems).set({ prenotifyClaimedAt: new Date(Date.now() - 6 * 60_000) })
    expect(await send(run.id)).toEqual({ sent: 1, failed: 0 })
    expect((await runs.getRun(run.id)).run.status).toBe('prenotified')
    expect((await runs.getRun(run.id)).items[0]?.prenotifiedAt).not.toBeNull()
  })

  test('a failed mail only releases its own claim', async () => {
    await addMember()
    const { run } = await create()
    sendMail.mockImplementationOnce(async () => {
      // Another worker took the claim over while this mail was in flight
      await db.update(schema.sepaRunItems).set({ prenotifyClaimedAt: new Date(Date.now() + 1000) })
      throw new Error('late failure')
    })
    await send(run.id)
    const [row] = await db.select().from(schema.sepaRunItems)
    expect(row?.prenotifyClaimedAt).not.toBeNull()
    expect(row?.prenotifiedAt).toBeNull()
  })

  test('maintenance releases stale claims and locks and purges old XML, keeping the hash', async () => {
    await addMember()
    const { run } = await create()
    await send(run.id)
    const { xml, sha256 } = await runs.exportRun(run.id, op)
    expect(xml.length).toBeGreaterThan(0)
    await db.update(schema.sepaRuns).set({ collectionDate: '2020-01-06', prenotifyLockAt: new Date(Date.now() - 3_600_000) })
    expect(await runs.runSepaMaintenance()).toMatchObject({ locks: 1, xmlPurged: 1 })
    const [row] = await db.select().from(schema.sepaRuns)
    expect(row).toMatchObject({ xmlEncrypted: null, xmlSha256: sha256, totalCents: 1500 })
    await expect(runs.exportRun(run.id, op)).rejects.toMatchObject({ status: 410 })
  })

  test('once a notice went out, the run cannot change; cancel still works', async () => {
    await addMember()
    await addMember()
    const { run } = await create()
    sendMail.mockRejectedValueOnce(new Error('x'))
    await send(run.id)
    await expect(runs.updateRun(run.id, { amountCents: 1 }, op)).rejects.toMatchObject({ status: 409 })
    expect((await runs.cancelRun(run.id, op)).run.status).toBe('cancelled')
    await expect(runs.startPrenotifications(run.id, op, 0)).rejects.toMatchObject({ status: 409 })
    await expect(runs.exportRun(run.id, op)).rejects.toMatchObject({ status: 409 })
  })

  test('export needs the prenotifications, validates, stores the file and returns the same bytes again', async () => {
    await addMember()
    const { run } = await create()
    await expect(runs.exportRun(run.id, op)).rejects.toMatchObject({ status: 409 })
    await send(run.id)
    const file = await runs.exportRun(run.id, op)
    expect(file.filename).toBe(`${run.msgId}.xml`)
    expect(file.xml).toContain('<MsgId>' + run.msgId + '</MsgId>')
    expect(file.xml).toContain('<SeqTp>RCUR</SeqTp>')
    expect(file.xml).toContain(`<ReqdColltnDt>${run.collectionDate}</ReqdColltnDt>`)
    expect((await runs.getRun(run.id)).run).toMatchObject({ status: 'exported', xmlSha256: file.sha256 })
    const [row] = await db.select().from(schema.sepaRuns)
    expect(row?.xmlEncrypted).not.toContain('DE89')
    expect((await runs.exportRun(run.id, op)).xml).toBe(file.xml)
    await expect(runs.cancelRun(run.id, op)).rejects.toMatchObject({ status: 409 })
    await expect(runs.startPrenotifications(run.id, op, 0)).rejects.toMatchObject({ status: 409 })
  })

  const exportProblems = async (id: number): Promise<{ status: number; problems: { memberId: number | null; itemId: number; code: string }[] }> => {
    const err = (await runs.exportRun(id, op).catch((e) => e)) as { status: number; res: Response }
    return { status: err.status, problems: ((await err.res.json()) as { problems: { memberId: number | null; itemId: number; code: string }[] }).problems }
  }

  test('export re-checks every member: changed IBAN, left, switched to transfer, minimised, deleted', async () => {
    const changed = await addMember()
    const left = await addMember()
    const transfer = await addMember()
    const minimised = await addMember()
    const fine = await addMember()
    const { run } = await create()
    await send(run.id)
    const set = (id: number, v: Partial<typeof schema.members.$inferInsert>) => db.update(schema.members).set(v).where(eq(schema.members.id, id))
    await set(changed, { ibanEncrypted: encrypt('DE02120300000000202051') })
    await set(left, { membershipEndDate: run.collectionDate })
    await set(transfer, { paymentMethod: 'transfer' })
    await set(minimised, { minimisedAt: new Date() })
    const { status, problems } = await exportProblems(run.id)
    expect(status).toBe(409)
    const byMember = Object.fromEntries(problems.map((p) => [p.memberId, p.code]))
    expect(byMember).toEqual({ [changed]: 'iban_changed', [left]: 'membership_ended', [transfer]: 'not_direct_debit', [minimised]: 'member_minimised' })
    expect(byMember[fine]).toBeUndefined()
    // The board takes the four out after their notices; the rest is exported, the removed ones are not in the file
    for (const item of await itemsOf(run.id)) if (item.memberId !== fine) await runs.removeItem(run.id, item.id, op)
    const state = await runs.getRun(run.id)
    expect(state.run).toMatchObject({ itemCount: 1, totalCents: 1500, status: 'prenotified' })
    expect(state.items.filter((i) => i.removedAt)).toHaveLength(4)
    const file = await runs.exportRun(run.id, op)
    expect(file.xml).toContain('<NbOfTxs>1</NbOfTxs>')
  })

  test('a deleted member shows up as member_gone, with the item id to remove', async () => {
    const gone = await addMember()
    await addMember()
    const { run } = await create()
    await send(run.id)
    await db.delete(schema.members).where(eq(schema.members.id, gone))
    const { problems } = await exportProblems(run.id)
    expect(problems).toMatchObject([{ memberId: null, itemId: expect.any(Number), code: 'member_gone' }])
  })

  test('the same member cannot be in two open runs on one collection date', async () => {
    const a = await addMember()
    const first = await create()
    const second = await create({ remittanceInfo: 'Anderer Text' }).catch((e) => e)
    expect(second).toMatchObject({ status: 409 })
    // Everybody is already in the first run: nothing left for a second one, and the draft lists it
    expect((await second.res.json()).excluded[0]).toMatchObject({ memberId: a, reasons: ['in_other_run'] })
    // A cancelled run frees the member; another date is fine anyway
    await runs.cancelRun(first.run.id, op)
    expect((await create({ remittanceInfo: 'Neu' })).items).toHaveLength(1)
    expect((await create({ collectionDate: futureDate(7), remittanceInfo: 'Spaeter' })).items).toHaveLength(1)
  })

  test('moving a draft onto a date where its members are already debited is refused', async () => {
    await addMember()
    const other = futureDate(7)
    await create({ collectionDate: other })
    const second = await create({ remittanceInfo: 'Zweiter' }).catch((e) => e)
    expect(second.run).toBeDefined()
    // second run on another date exists for the same member; moving it onto `other` is the conflict
    await expect(runs.updateRun(second.run.id, { collectionDate: other }, op)).rejects.toMatchObject({ status: 409 })
  })

  test('a double click creates one run', async () => {
    await addMember()
    const results = await Promise.allSettled([create(), create()])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(await db.select().from(schema.sepaRuns)).toHaveLength(1)
  })

  test('edits and claims are serialised on the run: no edit once a mail is claimed, no claim during an edit', async () => {
    await addMember()
    await addMember()
    const { run } = await create()
    const [a, b] = await itemsOf(run.id)
    // Item removal races with sending: whatever wins, the result is consistent
    const outcomes = await Promise.allSettled([
      runs.removeItem(run.id, (a as { id: number }).id, op),
      runs.updateRun(run.id, { amountCents: 2500 }, op),
      send(run.id),
    ])
    expect(outcomes.some((o) => o.status === 'fulfilled')).toBe(true)
    const state = await runs.getRun(run.id)
    const live = state.items.filter((i) => !i.removedAt)
    expect(state.run.itemCount).toBe(live.length)
    expect(state.run.totalCents).toBe(live.reduce((n, i) => n + i.amountCents, 0))
    const notified = live.filter((i) => i.prenotifiedAt)
    // Every mail that went out states the amount the run has now
    if (notified.length > 0) expect(new Set(live.map((i) => i.amountCents)).size).toBe(1)
    expect(b).toBeDefined()
  })

  test('items of other runs cannot be touched through this run', async () => {
    await addMember()
    const one = await create()
    await runs.cancelRun(one.run.id, op)
    const two = await create({ remittanceInfo: 'Zwei' })
    await expect(runs.removeItem(two.run.id, (one.items[0] as { id: number }).id, op)).rejects.toMatchObject({ status: 404 })
    await expect(runs.removeItem(one.run.id, (one.items[0] as { id: number }).id, op)).rejects.toMatchObject({ status: 409 })
  })

  test('deleting a member: draft items go, items of a prenotified or exported run keep their frozen data', async () => {
    const { deleteMember } = await import('../memberService')
    const m1 = await addMember({ ldapUid: null })
    const m2 = await addMember({ ldapUid: null })
    const draft = await create()
    await deleteMember(m1)
    expect((await runs.getRun(draft.run.id)).items.map((i) => i.memberId)).toEqual([m2])
    expect((await runs.getRun(draft.run.id)).run).toMatchObject({ itemCount: 1, totalCents: 1500 })
    await send(draft.run.id)
    const frozen = (await itemsOf(draft.run.id))[0] as { mandateRef: string; endToEndId: string }
    await deleteMember(m2)
    const after = await runs.getRun(draft.run.id)
    expect(after.items).toMatchObject([{ memberId: null, name: '', mandateRef: frozen.mandateRef, endToEndId: frozen.endToEndId, amountCents: 1500 }])
    // Removing the orphaned item is possible, an export with it is not
    await expect(runs.exportRun(draft.run.id, op)).rejects.toMatchObject({ status: 409 })
  })

  test('deleting a member whose run was exported keeps the run and its file', async () => {
    const { deleteMember } = await import('../memberService')
    const m = await addMember({ ldapUid: null })
    const { run } = await create()
    await send(run.id)
    const file = await runs.exportRun(run.id, op)
    await deleteMember(m)
    expect((await runs.getRun(run.id)).run).toMatchObject({ status: 'exported', xmlSha256: file.sha256 })
    expect((await runs.exportRun(run.id, op)).xml).toBe(file.xml)
  })

  test('export and a concurrent removal: the file and the run agree, whichever wins', async () => {
    await addMember()
    await addMember()
    await addMember()
    const { run } = await create()
    await send(run.id)
    const victim = ((await itemsOf(run.id))[0] as { id: number }).id
    const [exported, removed] = await Promise.allSettled([runs.exportRun(run.id, op), runs.removeItem(run.id, victim, op)])
    const state = await runs.getRun(run.id)
    if (exported.status === 'fulfilled') {
      // Export before the removal: three in the file, the removal then finds a closed run.
      // Export after it: two in the file. Either way the run says the same as the file.
      const inFile = exported.value.xml.includes('<NbOfTxs>3</NbOfTxs>') ? 3 : 2
      expect(removed.status).toBe(inFile === 3 ? 'rejected' : 'fulfilled')
      expect(state.run.itemCount).toBe(inFile)
      expect(state.run.totalCents).toBe(inFile * 1500)
    } else {
      expect(removed.status).toBe('fulfilled')
      expect((await runs.exportRun(run.id, op)).xml).toContain('<NbOfTxs>2</NbOfTxs>')
    }
  })

  test('resume after a restart: runs with a lock or a started, incomplete notice batch are sent on', async () => {
    await addMember()
    await addMember()
    const { run } = await create()
    sendMail.mockRejectedValueOnce(new Error('down'))
    await send(run.id)
    expect((await runs.getRun(run.id)).run.status).toBe('draft')
    // The process died: lock and a claim of the unsent item are left behind
    await db.update(schema.sepaRuns).set({ prenotifyLockAt: new Date() })
    await db.update(schema.sepaRunItems).set({ prenotifyClaimedAt: new Date() }).where((await import('drizzle-orm')).isNull(schema.sepaRunItems.prenotifiedAt))
    sendMail.mockClear()
    expect(await runs.resumePrenotifications(0)).toEqual([run.id])
    // The worker sets the status first and releases its lock after that
    const done = async (): Promise<boolean> => {
      const { status, prenotifying } = (await runs.getRun(run.id)).run
      return status === 'prenotified' && !prenotifying
    }
    for (let i = 0; i < 60 && !(await done()); i++) await Bun.sleep(50)
    expect((await runs.getRun(run.id)).run).toMatchObject({ status: 'prenotified', prenotifying: false })
    expect(sendMail).toHaveBeenCalledTimes(1)
    // Nothing left to resume
    expect(await runs.resumePrenotifications(0)).toEqual([])
  })

  test('a draft without any notice is not resumed', async () => {
    await addMember()
    await create()
    expect(await runs.resumePrenotifications(0)).toEqual([])
  })

  test('shutdown hands the run back: lock and unsent claims are released', async () => {
    await addMember()
    const { run } = await create()
    sendMail.mockImplementationOnce(() => new Promise((r) => setTimeout(() => r({}), 300)))
    const worker = send(run.id)
    await Bun.sleep(100)
    await runs.stopPrenotifyWorkers(20)
    const [item] = await db.select().from(schema.sepaRunItems)
    expect(item?.prenotifyClaimedAt).toBeNull()
    expect((await db.select().from(schema.sepaRuns))[0]?.prenotifyLockAt).toBeNull()
    await worker
    runs.resetPrenotifyWorkers()
  })

  test('moving a date takes the create lock: a concurrent create on that date and a move cannot both win', async () => {
    await addMember()
    const other = futureDate(7)
    const first = await create({ remittanceInfo: 'Eins' })
    const results = await Promise.allSettled([
      runs.updateRun(first.run.id, { collectionDate: other }, op),
      create({ collectionDate: other, remittanceInfo: 'Zwei' }),
    ])
    // The only member is debited on `other` by exactly one run
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const onOther = (await db.select().from(schema.sepaRuns)).filter((r) => r.collectionDate === other)
    expect(onOther).toHaveLength(1)
  })

  test('the IBAN fingerprint is a keyed hash, stable, and not derived from the IBAN alone', async () => {
    const { fingerprint } = await import('../../common/crypto')
    const a = fingerprint('DE89370400440532013000')
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(fingerprint('DE89370400440532013000')).toBe(a)
    expect(a).not.toBe(fingerprint('DE02120300000000202051'))
    expect(a).not.toBe((await import('node:crypto')).createHash('sha256').update('DE89370400440532013000').digest('hex'))
  })

  test('audit entries hold no IBAN or name', async () => {
    await addMember()
    const { run } = await create()
    await send(run.id)
    await runs.exportRun(run.id, op)
    await (await import('../auditLog')).flushAuditLog()
    const rows = await db.select().from(schema.auditLog)
    expect(rows.map((r) => r.action).sort()).toEqual(['SEPA_PRENOTIFICATIONS_SENT', 'SEPA_RUN_CREATED', 'SEPA_RUN_EXPORTED'])
    const dump = JSON.stringify(rows)
    expect(dump).not.toContain('DE89')
    expect(dump).not.toContain('Erika')
  })

  test('XML of an exported run validates against the ISO schema (xmllint)', async () => {
    const xmllint = Bun.which('xmllint')
    if (!xmllint) return
    await addMember()
    await addMember({ accountHolder: 'Jürgen Groß & Söhne' })
    const { run } = await create()
    await send(run.id)
    const { xml } = await runs.exportRun(run.id, op)
    const proc = Bun.spawnSync([xmllint, '--noout', '--schema', new URL('../sepa/__tests__/schema/pain.008.001.08.xsd', import.meta.url).pathname, '-'], {
      stdin: new TextEncoder().encode(xml),
    })
    expect(proc.stderr.toString()).toContain('validates')
    expect(proc.exitCode).toBe(0)
  })
})
