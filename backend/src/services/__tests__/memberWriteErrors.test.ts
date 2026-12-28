// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, afterAll, beforeEach, spyOn } from 'bun:test'

/** Membership numbers and write errors of the member service, with a fake database */
let numbersFail = false
let inserts = 0
const current = { id: 1, firstName: 'A', lastName: 'B', membershipNumber: '1', ldapUid: null, paymentMethod: 'transfer' }
let updateError: Error | null = null
const rows = { from: () => rows, where: () => rows, limit: () => Promise.resolve([current]) }

const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({
  transaction: (): Promise<unknown> =>
    numbersFail ? Promise.reject(new Error('lock timeout')) : Promise.resolve([{ membershipNumber: '7' }]),
  select: (): unknown => rows,
  update: (): unknown => ({
    set: () => ({ where: () => ({ returning: () => (updateError ? Promise.reject(updateError) : Promise.resolve([current])) }) }),
  }),
  insert: (): unknown => {
    inserts += 1
    return { values: () => ({ returning: () => Promise.resolve([current]) }) }
  },
})

const { createMember, getNextMembershipNumber, updateMember } = await import('../memberService')

afterAll(() => restoreDb())
beforeEach(() => {
  numbersFail = false
  inserts = 0
  updateError = null
})

describe('membership number', () => {
  test('follows the highest numeric one', async () => {
    expect(await getNextMembershipNumber()).toBe('8')
  })

  test('a failing lookup creates no member instead of inventing a number', async () => {
    numbersFail = true
    const silent = spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(createMember({ firstName: 'A', lastName: 'B', paymentMethod: 'transfer' } as never)).rejects.toThrow('Failed to create member')
    silent.mockRestore()
    expect(inserts).toBe(0)
  })
})

describe('updateMember', () => {
  const taken = (): Error =>
    Object.assign(new Error('Failed query'), { cause: { code: '23505', constraint_name: 'members_membership_number_unique' } })

  test('a membership number in use answers 409', async () => {
    updateError = taken()
    const silent = spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(updateMember(1, { membershipNumber: '5' })).rejects.toMatchObject({ status: 409 })
    silent.mockRestore()
  })

  test('the log names the changed fields, not their values', async () => {
    const lines: string[] = []
    const log = spyOn(console, 'log').mockImplementation((line: string) => void lines.push(line))
    await updateMember(1, { street: 'Lindenweg', birthDate: '1999-04-03', notes: 'private note', accountHolder: 'Erika Muster' })
    log.mockRestore()
    const logged = lines.join('\n')
    expect(logged).toContain('birthDate')
    for (const value of ['Lindenweg', '1999-04-03', 'private note', 'Erika Muster']) expect(logged).not.toContain(value)
  })
})
