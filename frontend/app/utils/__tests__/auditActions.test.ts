// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { AUDIT_ACTION_FILTERS } from '../auditActions'

const backend = Bun.file(new URL('../../../../backend/src/services/auditLog.ts', import.meta.url))

describe('audit log action filter', () => {
  test('offers every action the backend stores', async () => {
    const source = await backend.text()
    const list = source.slice(source.indexOf('export const AUDIT_ACTIONS = ['))
    const stored = [...list.slice(0, list.indexOf(']')).matchAll(/'([A-Z_]+)'/g)].map((m) => m[1])
    expect(stored.length).toBeGreaterThan(30)
    expect([...AUDIT_ACTION_FILTERS].sort()).toEqual(stored.sort() as string[])
  })
})
