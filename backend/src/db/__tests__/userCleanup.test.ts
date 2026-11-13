import { describe, expect, test, mock, beforeEach, afterAll } from 'bun:test'

// The cleanup after an LDAP delete goes by ldap uid, never by mail

process.env['DATABASE_URL'] ??= 'postgres://test@127.0.0.1:1/test'

const realDb = { ...(await import('../index')) }
afterAll(() => {
  mock.module('../index', () => realDb)
})

const conditions: unknown[] = []
const chain = (): unknown => {
  const q: Record<string, unknown> = {}
  q['where'] = (c: unknown): unknown => {
    conditions.push(c)
    return q
  }
  q['returning'] = (): unknown => Promise.resolve([{ id: 1 }])
  return q
}
mock.module('../index', () => ({ db: { delete: chain } }))

const { deleteUserFromDatabase, deleteUsersFromDatabase } = await import('../userCleanup')

/** Names of the columns and the values bound in a drizzle condition */
function flatten(node: unknown, out: unknown[] = [], seen = new Set<unknown>()): unknown[] {
  if (!node || typeof node !== 'object' || seen.has(node)) return out
  seen.add(node)
  const n = node as { name?: unknown; value?: unknown }
  if (typeof n.name === 'string') out.push(n.name)
  if (n.value !== undefined && typeof n.value !== 'object') out.push(n.value)
  for (const [key, child] of Object.entries(node)) {
    if (key === 'table') continue // a column points back at its table and all its columns
    if (typeof child === 'string') out.push(child)
    else flatten(child, out, seen)
  }
  return out
}

beforeEach(() => {
  conditions.length = 0
})

describe('user cleanup', () => {
  test('deletes by the ldap_uid column', async () => {
    await deleteUserFromDatabase('anna')
    expect(conditions.length).toBe(1)
    const parts = flatten(conditions[0])
    expect(parts).toContain('ldap_uid')
    expect(parts).toContain('anna')
    expect(parts).not.toContain('email_university')
  })

  test('skips an empty or missing uid', async () => {
    await deleteUserFromDatabase('')
    await deleteUserFromDatabase(undefined)
    expect((await deleteUsersFromDatabase(['', ''])).membersDeleted).toBe(0)
    expect(conditions).toEqual([])
  })

  test('batch deletes by ldap_uid in one statement', async () => {
    const result = await deleteUsersFromDatabase(['anna', '', 'bob'])
    expect(result.membersDeleted).toBe(1)
    expect(conditions.length).toBe(1)
    const parts = flatten(conditions[0])
    expect(parts).toContain('ldap_uid')
    expect(parts).toContain('bob')
    expect(parts).not.toContain('email_university')
  })
})
