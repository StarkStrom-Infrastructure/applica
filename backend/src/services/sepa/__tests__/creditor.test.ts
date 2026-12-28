// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { sepaCreditorFromConfig } from '../creditor'

const base = {
  creditorId: 'DE98ZZZ09999999999',
  creditorName: 'Example Club e.V.',
  creditorIban: 'DE89370400440532013000',
  creditorBic: undefined,
  creditorAddress: { street: 'Hauptstr.', buildingNumber: '1', postcode: '80331', town: 'München', country: 'DE' },
} as never

describe('sepaCreditorFromConfig', () => {
  test('maps the settings to the pain.008 creditor', () => {
    expect(sepaCreditorFromConfig(base)).toEqual({
      name: 'Example Club e.V.',
      iban: 'DE89370400440532013000',
      bic: null,
      creditorId: 'DE98ZZZ09999999999',
      address: { street: 'Hauptstr.', buildingNumber: '1', postCode: '80331', town: 'München', country: 'DE' },
    })
  })

  test('no address without a town, nothing without IBAN or creditor id', () => {
    const noTown = { ...(base as object), creditorAddress: { country: 'DE' } } as never
    expect(sepaCreditorFromConfig(noTown)?.address).toBeNull()
    expect(sepaCreditorFromConfig({ ...(base as object), creditorIban: undefined } as never)).toBeNull()
    expect(sepaCreditorFromConfig({ ...(base as object), creditorId: undefined } as never)).toBeNull()
  })
})
