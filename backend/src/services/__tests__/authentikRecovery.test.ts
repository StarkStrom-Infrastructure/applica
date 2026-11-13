import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

// The module opens its database client on import (lazily connecting); the
// pure tests below never reach it. TEST_DATABASE_URL (a throwaway
// PostgreSQL) switches on the database tests at the end of this file.
const TEST_DB = process.env['TEST_DATABASE_URL']
const dbUrlWasSet = process.env['DATABASE_URL'] !== undefined
process.env['DATABASE_URL'] = TEST_DB ?? process.env['DATABASE_URL'] ?? 'postgres://test@127.0.0.1:1/test'
afterAll(() => {
  if (!dbUrlWasSet) delete process.env['DATABASE_URL']
})

const {
  MAX_AGE_MS, attempt, authentikConfig, authentikEnabled, backoffMs, enqueueRecoveryMail, runDueJobs, startAuthentikRecoveryWorker,
} = await import('../authentikRecovery')
type AuthentikConfig = import('../authentikRecovery').AuthentikConfig

const cfg: AuthentikConfig = {
  baseUrl: 'https://idp.example.org',
  token: 'test-token-not-real',
  recoveryStage: '11111111-2222-3333-4444-555555555555',
  ldapSourceSlug: 'ldap',
}

type Call = { method: string; url: string; body?: unknown; auth?: string }

/** A fake authentik: routes by "METHOD path-prefix", answers in order */
function fakeAuthentik(routes: Record<string, (Response | Error)[]>): { calls: Call[]; fetchFn: typeof fetch } {
  const calls: Call[] = []
  const fetchFn = (async (url: string, init: RequestInit) => {
    const method = init.method ?? 'GET'
    const path = new URL(url).pathname + new URL(url).search
    calls.push({
      method,
      url: path,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      auth: (init.headers as Record<string, string>)['Authorization'],
    })
    const key = Object.keys(routes).find((k) => `${method} ${path}`.startsWith(k))
    const queue = key ? routes[key] : undefined
    const next = queue?.shift()
    if (!next) return new Response('{}', { status: 404 })
    if (next instanceof Error) throw next
    return next
  }) as unknown as typeof fetch
  return { calls, fetchFn }
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })
const users = (...names: string[]): Response => json({ results: names.map((username, i) => ({ pk: 40 + i, username })) })
const job = (attempts = 0, ageMs = 0): { username: string; attempts: number; createdAt: Date } => ({ username: 'max.muster', attempts, createdAt: new Date(Date.now() - ageMs) })

describe('authentikConfig', () => {
  const KEYS = ['AUTHENTIK_URL', 'AUTHENTIK_TOKEN', 'AUTHENTIK_RECOVERY_STAGE', 'AUTHENTIK_LDAP_SOURCE_SLUG']
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  const setEnv = (values: Record<string, string>): void => {
    for (const k of KEYS) delete process.env[k]
    Object.assign(process.env, values)
  }
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  test('disabled unless URL, token and stage are all set', () => {
    setEnv({})
    expect(authentikConfig()).toBeNull()
    expect(authentikEnabled()).toBe(false)
    setEnv({ AUTHENTIK_URL: 'https://x', AUTHENTIK_TOKEN: 't' })
    expect(authentikConfig()).toBeNull()
    setEnv({ AUTHENTIK_URL: 'https://x', AUTHENTIK_RECOVERY_STAGE: 's' })
    expect(authentikConfig()).toBeNull()
  })

  test('trims the URL and makes the LDAP source optional', () => {
    setEnv({ AUTHENTIK_URL: 'https://x/', AUTHENTIK_TOKEN: 't', AUTHENTIK_RECOVERY_STAGE: 's' })
    expect(authentikConfig()).toEqual({ baseUrl: 'https://x', token: 't', recoveryStage: 's', ldapSourceSlug: undefined })
    expect(authentikEnabled()).toBe(true)
  })

  test('disabled mode queues nothing', async () => {
    setEnv({})
    expect(await enqueueRecoveryMail('max.muster')).toBe(false)
    expect(startAuthentikRecoveryWorker()).toBeNull()
  })
})

describe('attempt', () => {
  test('user present: sends the recovery mail with the stage in the body', async () => {
    const { calls, fetchFn } = fakeAuthentik({
      'GET /api/v3/core/users/': [users('max.muster')],
      'POST /api/v3/core/users/40/recovery_email/': [new Response(null, { status: 204 })],
    })
    expect(await attempt(cfg, job(), new Date(), fetchFn)).toEqual({ status: 'sent' })
    expect(calls[0].url).toBe('/api/v3/core/users/?username=max.muster')
    expect(calls[1].body).toEqual({ email_stage: cfg.recoveryStage })
    expect(calls.every((c) => c.auth === `Bearer ${cfg.token}`)).toBe(true)
  })

  test('user missing: retries, triggers the LDAP sync on the first miss', async () => {
    const { calls, fetchFn } = fakeAuthentik({
      'GET /api/v3/core/users/': [users()],
      'GET /api/v3/sources/ldap/ldap/': [json({ pk: 'src-uuid' })],
      'GET /api/v3/tasks/schedules/?rel_obj_id=src-uuid': [
        json({ results: [{ id: 's1', actor_name: 'x.other' }, { id: 's2', actor_name: 'authentik.sources.ldap.tasks.ldap_sync' }] }),
      ],
      'POST /api/v3/tasks/schedules/s2/send/': [new Response(null, { status: 204 })],
    })
    const r = await attempt(cfg, job(0), new Date(), fetchFn)
    expect(r).toMatchObject({ status: 'retry', delayMs: 30_000 })
    expect(calls.map((c) => c.method + ' ' + c.url.split('?')[0])).toContain('POST /api/v3/tasks/schedules/s2/send/')
  })

  test('user missing on a later try: no sync trigger', async () => {
    const { calls, fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': [users()] })
    expect((await attempt(cfg, job(1), new Date(), fetchFn)).status).toBe('retry')
    expect(calls).toHaveLength(1)
  })

  test('a failing sync trigger does not stop the retry', async () => {
    const { fetchFn } = fakeAuthentik({
      'GET /api/v3/core/users/': [users()],
      'GET /api/v3/sources/ldap/ldap/': [json({}, 500)],
    })
    expect((await attempt(cfg, job(0), new Date(), fetchFn)).status).toBe('retry')
  })

  test('without a source slug no sync is triggered', async () => {
    const { calls, fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': [users()] })
    await attempt({ ...cfg, ldapSourceSlug: undefined }, job(0), new Date(), fetchFn)
    expect(calls).toHaveLength(1)
  })

  test('only an exact username match counts', async () => {
    const { fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': [users('max.muster2')] })
    expect((await attempt(cfg, job(1), new Date(), fetchFn)).status).toBe('retry')
  })

  test('5xx and network errors are retried', async () => {
    const a = fakeAuthentik({ 'GET /api/v3/core/users/': [json({}, 503)] })
    expect(await attempt(cfg, job(1), new Date(), a.fetchFn)).toMatchObject({ status: 'retry', error: expect.stringContaining('503') })
    const b = fakeAuthentik({ 'GET /api/v3/core/users/': [new TypeError('connect ECONNREFUSED idp.example.org')] })
    const r = await attempt(cfg, job(1), new Date(), b.fetchFn)
    expect(r).toMatchObject({ status: 'retry', error: 'authentik unreachable' })
  })

  test('4xx fails at once (bad token, validation)', async () => {
    for (const status of [400, 401, 403]) {
      const { fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': [json({}, status)] })
      expect(await attempt(cfg, job(1), new Date(), fetchFn)).toMatchObject({ status: 'failed' })
    }
    const { fetchFn } = fakeAuthentik({
      'GET /api/v3/core/users/': [users('max.muster')],
      'POST /api/v3/core/users/40/recovery_email/': [json({ email_stage: ['invalid'] }, 400)],
    })
    expect(await attempt(cfg, job(), new Date(), fetchFn)).toMatchObject({ status: 'failed' })
  })

  test('429 is retried', async () => {
    const { fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': [json({}, 429)] })
    expect((await attempt(cfg, job(1), new Date(), fetchFn)).status).toBe('retry')
  })

  test('gives up after 30 minutes, with or without the user', async () => {
    const old = job(9, MAX_AGE_MS + 1000)
    const missing = fakeAuthentik({ 'GET /api/v3/core/users/': [users()] })
    expect((await attempt(cfg, old, new Date(), missing.fetchFn)).status).toBe('failed')
    const down = fakeAuthentik({ 'GET /api/v3/core/users/': [json({}, 502)] })
    expect((await attempt(cfg, old, new Date(), down.fetchFn)).status).toBe('failed')
  })

  test('the token and the username never end up in an error message', async () => {
    const { fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': [json({}, 403)] })
    const r = await attempt(cfg, job(1), new Date(), fetchFn)
    const text = JSON.stringify(r)
    expect(text).not.toContain(cfg.token)
    expect(text).not.toContain('max.muster')
  })
})

test('backoff grows and is capped at five minutes', () => {
  expect([0, 1, 2, 3, 4, 8].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000])
})

describe.skipIf(!TEST_DB)('jobs in PostgreSQL (TEST_DATABASE_URL)', () => {
  const KEYS = ['AUTHENTIK_URL', 'AUTHENTIK_TOKEN', 'AUTHENTIK_RECOVERY_STAGE']
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  let sql: typeof import('../../db/index')['db']
  let jobs: typeof import('../../db/schema')['authentikRecoveryJobs']
  let realFetch: typeof fetch

  beforeAll(async () => {
    const { db } = await import('../../db/index')
    sql = db
    jobs = (await import('../../db/schema')).authentikRecoveryJobs
    const ddl = readFileSync(new URL('../../db/migrations/0015_authentik_recovery.sql', import.meta.url), 'utf8')
    await db.execute((await import('drizzle-orm')).sql.raw('DROP TABLE IF EXISTS authentik_recovery_jobs'))
    for (const stmt of ddl.split('--> statement-breakpoint')) await db.execute((await import('drizzle-orm')).sql.raw(stmt))
    process.env['AUTHENTIK_URL'] = 'https://idp.example.org'
    process.env['AUTHENTIK_TOKEN'] = 'test-token-not-real'
    process.env['AUTHENTIK_RECOVERY_STAGE'] = 'stage-uuid'
    realFetch = globalThis.fetch
  })

  afterEach(async () => {
    globalThis.fetch = realFetch
    await sql.delete(jobs)
  })

  afterAll(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  const fakeIdp = (userPresent: boolean): { sent: () => number } => {
    let sent = 0
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (init.method === 'POST' && String(url).endsWith('/recovery_email/')) {
        sent++
        return new Response(null, { status: 204 })
      }
      return new Response(JSON.stringify({ results: userPresent ? [{ pk: 7, username: 'max.muster' }] : [] }), { status: 200 })
    }) as unknown as typeof fetch
    return { sent: () => sent }
  }

  test('queueing twice keeps one open job', async () => {
    await enqueueRecoveryMail('max.muster')
    await enqueueRecoveryMail('max.muster')
    expect(await sql.select().from(jobs)).toHaveLength(1)
  })

  test('a due job is sent once, even from overlapping calls', async () => {
    const idp = fakeIdp(true)
    await enqueueRecoveryMail('max.muster')
    const later = new Date(Date.now() + 1000)
    // The in-process guard makes the second call a no-op; the claim is what
    // protects a second instance, which the next test exercises directly
    await Promise.all([runDueJobs(later), runDueJobs(later)])
    expect(idp.sent()).toBe(1)
    const [row] = await sql.select().from(jobs)
    expect(row).toMatchObject({ status: 'sent', attempts: 1 })
  })

  test('a claimed job is not due again within the lease', async () => {
    const idp = fakeIdp(false)
    await enqueueRecoveryMail('max.muster')
    const t = new Date(Date.now() + 1000)
    expect(await runDueJobs(t)).toBe(1)
    const [row] = await sql.select().from(jobs)
    expect(row).toMatchObject({ status: 'pending', attempts: 1, lastError: 'user not in authentik yet' })
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(t.getTime())
    expect(await runDueJobs(t)).toBe(0)
    expect(idp.sent()).toBe(0)
  })

  test('the job is sent once the user shows up', async () => {
    fakeIdp(false)
    await enqueueRecoveryMail('max.muster')
    await runDueJobs(new Date(Date.now() + 1000))
    const idp = fakeIdp(true)
    expect(await runDueJobs(new Date(Date.now() + 10 * 60_000))).toBe(1)
    expect(idp.sent()).toBe(1)
    expect((await sql.select().from(jobs))[0]).toMatchObject({ status: 'sent', attempts: 2 })
  })
})
