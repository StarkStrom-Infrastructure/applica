// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, afterAll, setSystemTime, spyOn } from 'bun:test'

/** Creating an application: signing day in the club's time zone, one transaction */
const values: Record<string, unknown>[] = []
let inTransaction = false
let failFields = false
const insertedOutside: unknown[] = []

const insert = (): unknown => ({
  values: (v: Record<string, unknown> | unknown[]) => {
    if (!inTransaction) insertedOutside.push(v)
    if (Array.isArray(v)) return failFields ? Promise.reject(new Error('foreign key')) : Promise.resolve([])
    values.push(v)
    return { returning: () => Promise.resolve([{ id: 3, status: 'unconfirmed' }]) }
  },
})

const { overrideDb } = await import('../../db/db')
let rolledBack = false
const restoreDb = overrideDb({
  insert,
  transaction: async (run: (tx: unknown) => Promise<unknown>): Promise<unknown> => {
    inTransaction = true
    try {
      return await run({ insert })
    } catch (err) {
      rolledBack = true
      throw err
    } finally {
      inTransaction = false
    }
  },
})

const { createApplication } = await import('../membershipApplicationService')

const hadKey = process.env['DATA_ENCRYPTION_KEY']
process.env['DATA_ENCRYPTION_KEY'] ??= Buffer.alloc(32, 1).toString('base64')
const { resetConfig } = await import('../../config')
resetConfig()

afterAll(() => {
  restoreDb()
  setSystemTime()
  if (hadKey === undefined) delete process.env['DATA_ENCRYPTION_KEY']
  resetConfig()
})

const data = { firstName: 'A', lastName: 'B', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' } as never

describe('createApplication', () => {
  test('signs on the day it is in Berlin, not in UTC', async () => {
    setSystemTime(new Date('2026-03-01T23:30:00Z'))
    await createApplication(data)
    setSystemTime()
    expect(values.at(-1)?.['signedAt']).toBe('2026-03-02')
  })

  test('a failing field link rolls the application back', async () => {
    failFields = true
    const silent = spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(createApplication({ ...(data as object), fields: [99] } as never)).rejects.toThrow('Failed to create membership application')
    silent.mockRestore()
    expect(rolledBack).toBe(true)
    expect(insertedOutside).toHaveLength(0)
  })
})
