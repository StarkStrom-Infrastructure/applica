// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { addMonths, instructionStatus } from '../instructionStatus'

const at = (iso: string): Date => new Date(`${iso}T12:00:00Z`)
const once = { version: 1, validityMonths: null }
const yearly = { version: 1, validityMonths: 12 }

describe('addMonths', () => {
  test('clamps to the last day of a shorter month', () => {
    expect(addMonths(at('2026-01-31'), 1).toISOString().slice(0, 10)).toBe('2026-02-28')
    expect(addMonths(at('2026-03-15'), 12).toISOString().slice(0, 10)).toBe('2027-03-15')
  })
})

describe('instructionStatus', () => {
  const now = at('2026-11-27')

  test('open without any acknowledgement', () => {
    expect(instructionStatus(once, [], now).status).toBe('open')
  })

  test('signed while awaiting confirmation', () => {
    expect(instructionStatus(once, [{ version: 1, signedAt: at('2026-11-01'), confirmedAt: null }], now).status).toBe('signed')
  })

  test('done once confirmed, never expires without validity', () => {
    const r = instructionStatus(once, [{ version: 1, signedAt: at('2010-01-01'), confirmedAt: at('2010-01-02') }], now)
    expect(r.status).toBe('done')
    expect(r.validUntil).toBeNull()
  })

  test('done until confirmation + validity, then expired', () => {
    const ack = { version: 1, signedAt: at('2025-12-01'), confirmedAt: at('2025-12-02') }
    expect(instructionStatus(yearly, [ack], now)).toMatchObject({ status: 'done' })
    expect(instructionStatus(yearly, [ack], at('2026-12-03')).status).toBe('expired')
  })

  test('a new signature while expired is signed, not expired', () => {
    const acks = [
      { version: 1, signedAt: at('2024-01-01'), confirmedAt: at('2024-01-02') },
      { version: 1, signedAt: at('2026-11-20'), confirmedAt: null },
    ]
    expect(instructionStatus(yearly, acks, now).status).toBe('signed')
  })

  test('a bumped version makes older confirmations outdated', () => {
    const acks = [{ version: 1, signedAt: at('2026-10-01'), confirmedAt: at('2026-10-02') }]
    expect(instructionStatus({ version: 2, validityMonths: 12 }, acks, now).status).toBe('outdated')
  })

  test('paper entries count from the paper date, not the entry time', () => {
    const paper = { version: 1, signedAt: at('2025-06-01'), confirmedAt: at('2026-11-27'), method: 'paper' }
    const r = instructionStatus(yearly, [paper], now)
    expect(r.status).toBe('expired')
    expect(r.validUntil?.toISOString().slice(0, 10)).toBe('2026-06-01')
    expect(instructionStatus(yearly, [{ ...paper, signedAt: at('2026-06-02') }], now).status).toBe('done')
  })

  test('a paper entry of an older version is outdated after a bump', () => {
    const paper = { version: 1, signedAt: at('2026-06-01'), confirmedAt: at('2026-06-02'), method: 'paper' }
    expect(instructionStatus({ version: 2, validityMonths: null }, [paper], now).status).toBe('outdated')
  })
})
