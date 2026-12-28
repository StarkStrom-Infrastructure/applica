// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resetConfig } from '../../config'
import { Hono } from 'hono'

/**
 * /api/health and /api/ready. The database and the LDAP connection are
 * stand-ins; the journal is the real one.
 */
const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  LDAP_URL: 'ldap://127.0.0.1:1',
  LDAP_BASE_DN: 'dc=example,dc=org',
  LDAP_ADMIN_PASSWORD: 'unused',
  LDAP_LEADER_DN: 'cn=leaders,dc=example,dc=org',
  LDAP_BOARD_DN: 'cn=board,dc=example,dc=org',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()

const { overrideDb } = await import('../../db/db')
const { overrideLdap } = await import('../../ldap')
const { app: healthApp } = await import('../health')
const { resetReadyCache } = await import('../../services/health')
const { registerJob, recordRun, resetJobStatus } = await import('../../services/jobStatus')

const app = new Hono().basePath('/api')
app.route('/', healthApp)

const journalCount = (JSON.parse(readFileSync(new URL('../../db/migrations/meta/_journal.json', import.meta.url), 'utf8')) as { entries: unknown[] }).entries.length

/** execute() answers "select 1" and the migration count */
function fakeDb(opts: { down?: boolean; applied?: number; versions?: string[] } = {}): unknown {
  return {
    execute: async (query: { queryChunks: unknown[] }) => {
      if (opts.down) throw new Error('connect ECONNREFUSED db.internal.example:5432 password=hunter2')
      const text = JSON.stringify(query.queryChunks)
      if (text.includes('declarations_version')) return (opts.versions ?? []).map((version) => ({ version }))
      return text.includes('__drizzle_migrations') ? [{ n: opts.applied ?? journalCount }] : [{ '?column?': 1 }]
    },
  }
}

const ldapOk = { getLdapClient: async () => ({}) as never, safeUnbind: async () => {} }
const ldapDown = {
  getLdapClient: async (): Promise<never> => {
    throw new Error('LDAP unavailable cn=admin,dc=example,dc=org ldap.internal.example')
  },
  safeUnbind: async () => {},
}

let restore: (() => void)[] = []
const stub = (db: unknown, ldap: Parameters<typeof overrideLdap>[0]): void => {
  restore = [overrideDb(db), overrideLdap(ldap)]
}

beforeEach(() => {
  resetReadyCache()
  resetJobStatus()
})
afterEach(() => {
  for (const r of restore) r()
  restore = []
})
afterAll(() => {
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const get = async (path: string): Promise<Response> => app.request(path)
const json = async (res: Response): Promise<any> => res.json()

describe('GET /api/health', () => {
  test('answers 200 without touching database or LDAP', async () => {
    stub(fakeDb({ down: true }), ldapDown)
    const res = await get('/api/health')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok' })
  })
})

describe('GET /api/ready', () => {
  test('ok when database, migrations and LDAP are fine', async () => {
    stub(fakeDb(), ldapOk)
    const res = await get('/api/ready')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      status: 'ok',
      checks: { db: { ok: true }, migrations: { ok: true }, ldap: { ok: true }, jobs: { ok: true }, legalTexts: { ok: true } },
    })
  })

  test('database down: 503 and nothing from the error in the body', async () => {
    stub(fakeDb({ down: true }), ldapOk)
    const res = await get('/api/ready')
    const text = await res.text()
    expect(res.status).toBe(503)
    const body = JSON.parse(text)
    expect(body.status).toBe('down')
    expect(body.checks.db.ok).toBe(false)
    expect(body.checks.migrations.ok).toBe(false)
    for (const leak of ['ECONNREFUSED', 'hunter2', 'db.internal', 'password']) expect(text).not.toContain(leak)
  })

  test('migrations behind the journal: 503', async () => {
    stub(fakeDb({ applied: journalCount - 1 }), ldapOk)
    const res = await get('/api/ready')
    const body = await json(res)
    expect(res.status).toBe(503)
    expect(body.status).toBe('down')
    expect(body.checks.db.ok).toBe(true)
    expect(body.checks.migrations.ok).toBe(false)
  })

  test('a stored declarations version without texts: degraded with 200, version not in the body', async () => {
    stub(fakeDb({ versions: ['1999-01'] }), ldapOk)
    const res = await get('/api/ready')
    const text = await res.text()
    expect(res.status).toBe(200)
    expect(JSON.parse(text).status).toBe('degraded')
    expect(JSON.parse(text).checks.legalTexts.ok).toBe(false)
    expect(text).not.toContain('1999-01')
  })

  test('the sample version itself counts as installed', async () => {
    stub(fakeDb({ versions: ['muster-1'] }), ldapOk)
    expect((await json(await get('/api/ready'))).checks.legalTexts.ok).toBe(true)
  })

  test('LDAP down: degraded with 200, no DN or host in the body', async () => {
    stub(fakeDb(), ldapDown)
    const res = await get('/api/ready')
    const text = await res.text()
    expect(res.status).toBe(200)
    expect(JSON.parse(text).status).toBe('degraded')
    expect(JSON.parse(text).checks.ldap.ok).toBe(false)
    for (const leak of ['cn=admin', 'ldap.internal', 'unavailable']) expect(text).not.toContain(leak)
  })

  test('a hanging LDAP bind is cut off after the timeout', async () => {
    stub(fakeDb(), { getLdapClient: () => new Promise<never>(() => {}), safeUnbind: async () => {} })
    const started = Date.now()
    const res = await get('/api/ready')
    expect(res.status).toBe(200)
    expect((await json(res)).checks.ldap.ok).toBe(false)
    expect(Date.now() - started).toBeLessThan(4000)
  })

  test('the result is cached for a few seconds', async () => {
    let calls = 0
    const db = fakeDb() as { execute: (q: never) => Promise<unknown> }
    const counting = { execute: (q: never) => (calls++, db.execute(q)) }
    stub(counting, ldapOk)
    await get('/api/ready')
    const after = calls
    await get('/api/ready')
    await get('/api/ready')
    expect(calls).toBe(after)
  })

  test('reports job timestamps and a stale retention job as degraded', async () => {
    stub(fakeDb(), ldapOk)
    registerJob('retention', 1000, Date.now() - 10_000)
    const stale = await json(await get('/api/ready'))
    expect(stale.status).toBe('degraded')
    expect(stale.checks.jobs.ok).toBe(false)
    expect(stale.checks.jobs.retention).toEqual({ lastRunAt: null, lastOkAt: null, lastError: false })

    resetReadyCache()
    recordRun('retention', true)
    const fresh = await json(await get('/api/ready'))
    expect(fresh.status).toBe('ok')
    expect(fresh.checks.jobs.retention.lastOkAt).toMatch(/^\d{4}-\d\d-\d\dT/)
  })

  test('a failed run is flagged without a message', async () => {
    stub(fakeDb(), ldapOk)
    registerJob('retention', 86_400_000)
    registerJob('authentik', 15_000)
    recordRun('retention', false)
    recordRun('authentik', true)
    const body = await json(await get('/api/ready'))
    expect(body.checks.jobs.retention.lastError).toBe(true)
    expect(body.checks.jobs.retention.lastOkAt).toBeNull()
    expect(body.checks.jobs.authentik.lastError).toBe(false)
    // within 2x the interval: not stale yet
    expect(body.status).toBe('ok')
  })
})
