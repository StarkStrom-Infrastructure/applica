// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import {
  formatPhoneCleanupReport,
  planPhoneCleanup,
  runPhoneCleanup,
  type LdapMobileDirectory,
  type PhoneCleanupStore,
  type PhoneRow,
  type PhoneValues,
} from '../phoneCleanup'

/**
 * The cleanup against stand-ins for the database and LDAP - the backend has
 * no database in its unit tests. Synthetic members and numbers only.
 */

const row = (id: number, values: Partial<PhoneRow> = {}): PhoneRow => ({
  id,
  membershipNumber: String(1000 + id),
  ldapUid: null,
  phoneMobile: null,
  phoneLandline: null,
  emergencyContactPhone: null,
  ...values,
})

const fixtures = (): PhoneRow[] => [
  row(1, { phoneMobile: '+49 151 2345678' }), // valid, untouched
  row(2, { phoneMobile: '151 23456789', ldapUid: 'test.user2' }), // mirrored to LDAP
  row(3, { phoneMobile: '0151/2345678', phoneLandline: '089 123456' }),
  row(4, { phoneLandline: '89 1234567' }), // stays invalid
  row(5, { phoneMobile: '+49049 176 12345678', ldapUid: 'test.user5' }), // LDAP holds another number
  row(6, { emergencyContactPhone: '0049 160 1234567' }),
  row(7, { phoneMobile: '', phoneLandline: '0151 2345678 (work)' }), // stays invalid
  row(8, { phoneLandline: '0170 1234567', phoneMobile: '+49 170 7654321', ldapUid: 'test.user8' }), // mirror unchanged
  row(9, { phoneMobile: '0171 2345678', ldapUid: 'test.gone' }), // LDAP user deleted
]

/** In-memory members table with a transaction that rolls back on a throw */
function memoryStore(rows: PhoneRow[]): PhoneCleanupStore & { rows: PhoneRow[]; writes: number } {
  const store = {
    rows,
    writes: 0,
    read: async (): Promise<PhoneRow[]> => store.rows.map((r) => ({ ...r })),
    transaction: async <T,>(fn: (rows: PhoneRow[], update: (id: number, values: PhoneValues) => Promise<void>) => Promise<T>): Promise<T> => {
      const working = store.rows.map((r) => ({ ...r }))
      const result = await fn(
        working.map((r) => ({ ...r })),
        async (id, values) => {
          const target = working.find((r) => r.id === id)
          if (!target) throw new Error('no such row')
          Object.assign(target, values)
          store.writes++
        },
      )
      store.rows = working // commit
      return result
    },
  }
  return store
}

function memoryLdap(mobiles: Record<string, string | null>): LdapMobileDirectory & { mobiles: Record<string, string | null>; closed: boolean } {
  const ldap = {
    mobiles,
    closed: false,
    getMobile: async (uid: string): Promise<{ mobile: string | null } | undefined> => (uid in ldap.mobiles ? { mobile: ldap.mobiles[uid] ?? null } : undefined),
    setMobile: async (uid: string, mobile: string): Promise<void> => {
      ldap.mobiles[uid] = mobile
    },
    close: async (): Promise<void> => {
      ldap.closed = true
    },
  }
  return ldap
}

function recordingAudit(): { entries: string[]; memberUpdated: (id: number, nr: string, f: string[]) => void; ldapUserUpdated: (uid: string, a: string[]) => void } {
  const entries: string[] = []
  return {
    entries,
    memberUpdated: (id, nr, fields) => entries.push(`member ${id} ${nr} ${fields.join(',')}`),
    ldapUserUpdated: (uid, attributes) => entries.push(`ldap ${uid} ${attributes.join(',')}`),
  }
}

describe('planPhoneCleanup', () => {
  test('changes what can be converted and counts per field and pattern', () => {
    const plan = planPhoneCleanup(fixtures())

    expect(plan.membersChecked).toBe(9)
    expect(plan.changes.map((c) => [c.id, c.values])).toEqual([
      [2, { phoneMobile: '+4915123456789' }],
      [3, { phoneMobile: '+491512345678', phoneLandline: '+4989123456' }],
      [5, { phoneMobile: '+4917612345678' }],
      [6, { emergencyContactPhone: '+491601234567' }],
      [8, { phoneLandline: '+491701234567' }],
      [9, { phoneMobile: '+491712345678' }],
    ])
    expect(plan.membersStillInvalid).toBe(2)
    expect(plan.counts.phoneMobile).toEqual({ valid: 2, 'mobile-without-0': 1, 'national-0': 2, 'import-mangled': 1, empty: 3 })
    expect(plan.counts.phoneLandline).toEqual({ empty: 5, 'national-0': 2, unconvertible: 2 })
    expect(plan.counts.emergencyContactPhone).toEqual({ empty: 8, 'international-00': 1 })
  })

  test('LDAP candidates are linked members whose mirrored number changes', () => {
    const plan = planPhoneCleanup(fixtures())
    // 8: the landline changes, but LDAP mirrors the (valid) mobile number
    expect(plan.ldapCandidates).toBe(3)
    const change = plan.changes.find((c) => c.id === 2)
    expect(change?.mirroredBefore).toBe('151 23456789')
    expect(change?.mirroredAfter).toBe('+4915123456789')
  })
})

describe('runPhoneCleanup', () => {
  test('a dry run writes nothing, logs nothing and never opens LDAP', async () => {
    const store = memoryStore(fixtures())
    const audit = recordingAudit()
    let ldapOpened = false

    const result = await runPhoneCleanup({
      apply: false,
      store,
      audit,
      openLdap: async () => {
        ldapOpened = true
        return memoryLdap({})
      },
    })

    expect(result.applied).toBe(false)
    expect(result.plan.changes).toHaveLength(6)
    expect(store.writes).toBe(0)
    expect(store.rows).toEqual(fixtures())
    expect(audit.entries).toEqual([])
    expect(ldapOpened).toBe(false)
  })

  test('apply writes the changes, one audit entry per member, and syncs LDAP where it holds the same number', async () => {
    const store = memoryStore(fixtures())
    const audit = recordingAudit()
    const ldap = memoryLdap({
      'test.user2': '151 23456789', // the old spelling: updated
      'test.user5': '+49 30 1234567', // set in LDAP directly: left alone
      'test.user8': '+49 170 7654321',
    })

    const result = await runPhoneCleanup({ apply: true, store, audit, openLdap: async () => ldap })

    expect(store.writes).toBe(6)
    expect(store.rows.find((r) => r.id === 3)).toMatchObject({ phoneMobile: '+491512345678', phoneLandline: '+4989123456' })
    expect(store.rows.find((r) => r.id === 4)?.phoneLandline).toBe('89 1234567')
    expect(audit.entries.filter((e) => e.startsWith('member'))).toEqual([
      'member 2 1002 phoneMobile',
      'member 3 1003 phoneMobile,phoneLandline',
      'member 5 1005 phoneMobile',
      'member 6 1006 emergencyContactPhone',
      'member 8 1008 phoneLandline',
      'member 9 1009 phoneMobile',
    ])
    expect(audit.entries.filter((e) => e.startsWith('ldap'))).toEqual(['ldap test.user2 mobile'])
    expect(ldap.mobiles).toEqual({ 'test.user2': '+4915123456789', 'test.user5': '+49 30 1234567', 'test.user8': '+49 170 7654321' })
    expect(ldap.closed).toBe(true)
    expect(result.ldap).toEqual({ updated: 1, alreadyCurrent: 0, leftAlone: 1, userMissing: 1, failed: 0 })
  })

  test('a second run finds nothing left to change', async () => {
    const store = memoryStore(fixtures())
    await runPhoneCleanup({ apply: true, store, audit: recordingAudit() })
    const again = await runPhoneCleanup({ apply: true, store, audit: recordingAudit() })
    expect(again.plan.changes).toEqual([])
    expect(again.plan.membersStillInvalid).toBe(2)
  })

  test('a failing write rolls back every change and logs nothing', async () => {
    const store = memoryStore(fixtures())
    const audit = recordingAudit()
    const failing: PhoneCleanupStore = {
      read: store.read,
      transaction: (fn) =>
        store.transaction((rows, update) =>
          fn(rows, async (id, values) => {
            if (id === 5) throw new Error('connection lost')
            await update(id, values)
          }),
        ),
    }

    await expect(runPhoneCleanup({ apply: true, store: failing, audit })).rejects.toThrow('connection lost')
    expect(store.rows).toEqual(fixtures())
    expect(audit.entries).toEqual([])
  })

  test('without LDAP (--skip-ldap) the database is still cleaned', async () => {
    const store = memoryStore(fixtures())
    const result = await runPhoneCleanup({ apply: true, store, audit: recordingAudit() })
    expect(result.ldap).toBeNull()
    expect(store.writes).toBe(6)
  })

  test('LDAP unreachable: the database change stands, the sync counts as failed', async () => {
    const store = memoryStore(fixtures())
    const warnings: Record<string, unknown>[] = []
    const result = await runPhoneCleanup({
      apply: true,
      store,
      audit: recordingAudit(),
      openLdap: async () => {
        throw new Error('LDAP unavailable')
      },
      warn: (_message, meta) => warnings.push(meta),
    })
    expect(store.writes).toBe(6)
    expect(result.ldap?.failed).toBe(3)
    expect(warnings).toHaveLength(1)
  })
})

describe('formatPhoneCleanupReport', () => {
  test('counts only - no phone number, no name, no LDAP uid', async () => {
    const rows = fixtures().map((r) => ({ ...r, membershipNumber: `M-${r.id}` }))
    const dry = await runPhoneCleanup({ apply: false, store: memoryStore(rows), audit: recordingAudit() })
    const applied = await runPhoneCleanup({
      apply: true,
      store: memoryStore(rows),
      audit: recordingAudit(),
      openLdap: async () => memoryLdap({ 'test.user2': '151 23456789' }),
    })

    for (const report of [formatPhoneCleanupReport(dry), formatPhoneCleanupReport(applied)]) {
      for (const r of rows) {
        for (const value of [r.phoneMobile, r.phoneLandline, r.emergencyContactPhone, r.ldapUid, r.membershipNumber]) {
          if (value) expect(report).not.toContain(value)
        }
      }
      expect(report).not.toMatch(/\+49\d/)
    }

    const dryReport = formatPhoneCleanupReport(dry)
    expect(dryReport).toContain('DRY RUN')
    expect(dryReport).toMatch(/Members that would change:\s+6/)
    expect(dryReport).toMatch(/Members with a number still invalid:\s+2/)
    expect(formatPhoneCleanupReport(applied)).toMatch(/updated:\s+1/)
  })
})
