import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test'
import { resetConfig } from '../../config'
import { readdirSync, readFileSync } from 'node:fs'

// The module opens its database client on import (lazily connecting); the
// pure tests below never reach it. TEST_DATABASE_URL (a throwaway
// PostgreSQL) switches on the database tests at the end of this file.
const TEST_DB = process.env['TEST_DATABASE_URL']
const setForThisFile: string[] = []
for (const [key, value] of Object.entries({
  DATABASE_URL: TEST_DB ?? 'postgres://test@127.0.0.1:1/test',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '1',
  SMTP_FROM_NAME: 'Applica Test',
  SMTP_FROM_EMAIL: 'noreply@example.org',
  SMTP_REPLY_TO: 'board@example.org',
})) {
  if (key === 'DATABASE_URL' && TEST_DB) process.env[key] = value
  else if (process.env[key] === undefined) {
    process.env[key] = value
    resetConfig()
    setForThisFile.push(key)
  }
}
resetConfig()
afterAll(() => {
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})

const { MAX_AGE_MS, attempt, authentikConfig, authentikEnabled, backoffMs, enqueueWelcomeMail, runDueJobs, startAuthentikRecoveryWorker, userExists } =
  await import('../authentikRecovery')
type AuthentikConfig = import('../authentikRecovery').AuthentikConfig

const cfg: AuthentikConfig = { baseUrl: 'https://idp.example.org', token: 'test-token-not-real' }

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
  const KEYS = ['AUTHENTIK_URL', 'AUTHENTIK_TOKEN']
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  const setEnv = (values: Record<string, string>): void => {
    for (const k of KEYS) delete process.env[k]
    Object.assign(process.env, values)
    resetConfig()
  }
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    resetConfig()
  })

  test('disabled unless URL and token are set (one alone is refused at startup, see config.test.ts)', () => {
    setEnv({})
    expect(authentikConfig()).toBeNull()
    expect(authentikEnabled()).toBe(false)
  })

  test('trims the URL', () => {
    setEnv({ AUTHENTIK_URL: 'https://x/', AUTHENTIK_TOKEN: 't' })
    expect(authentikConfig()).toEqual({ baseUrl: 'https://x', token: 't' })
    expect(authentikEnabled()).toBe(true)
  })

  test('disabled mode queues nothing', async () => {
    setEnv({})
    expect(await enqueueWelcomeMail(1)).toBe(false)
    expect(startAuthentikRecoveryWorker()).toBeNull()
  })
})

describe('attempt', () => {
  test('user present: ready, one read-only request with the token', async () => {
    const { calls, fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': [users('max.muster')] })
    expect(await attempt(cfg, job(), new Date(), fetchFn)).toEqual({ status: 'ready' })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('/api/v3/core/users/?username=max.muster')
    expect(calls[0].auth).toBe(`Bearer ${cfg.token}`)
  })

  test('user missing: retry with backoff', async () => {
    const { fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': [users()] })
    expect(await attempt(cfg, job(2), new Date(), fetchFn)).toMatchObject({ status: 'retry', delayMs: 120_000 })
  })

  test('only an exact username match counts, case-insensitively', async () => {
    const a = fakeAuthentik({ 'GET /api/v3/core/users/': [users('max.muster2')] })
    expect((await attempt(cfg, job(1), new Date(), a.fetchFn)).status).toBe('retry')
    const b = fakeAuthentik({ 'GET /api/v3/core/users/': [users('Max.Muster')] })
    expect((await attempt(cfg, job(1), new Date(), b.fetchFn)).status).toBe('ready')
  })

  test('5xx, 429 and network errors are retried', async () => {
    for (const r of [json({}, 503), json({}, 429), new TypeError('connect ECONNREFUSED idp.example.org')]) {
      const { fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': [r] })
      expect((await attempt(cfg, job(1), new Date(), fetchFn)).status).toBe('retry')
    }
  })

  test('4xx falls back at once (bad token, missing permission)', async () => {
    for (const status of [400, 401, 403]) {
      const { fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': [json({}, status)] })
      expect(await attempt(cfg, job(1), new Date(), fetchFn)).toMatchObject({ status: 'fallback', error: `authentik answered HTTP ${status}` })
    }
  })

  test('falls back after 30 minutes, with or without the user missing', async () => {
    const old = job(9, MAX_AGE_MS + 1000)
    const missing = fakeAuthentik({ 'GET /api/v3/core/users/': [users()] })
    expect((await attempt(cfg, old, new Date(), missing.fetchFn)).status).toBe('fallback')
    const down = fakeAuthentik({ 'GET /api/v3/core/users/': [json({}, 502)] })
    expect((await attempt(cfg, old, new Date(), down.fetchFn)).status).toBe('fallback')
  })

  test('the token and the username never end up in an error message', async () => {
    const { fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': [json({}, 403)] })
    const text = JSON.stringify(await attempt(cfg, job(1), new Date(), fetchFn))
    expect(text).not.toContain(cfg.token)
    expect(text).not.toContain('max.muster')
  })

  test('userExists propagates retryability', async () => {
    const { fetchFn } = fakeAuthentik({ 'GET /api/v3/core/users/': [json({}, 500)] })
    await expect(userExists(cfg, 'max.muster', fetchFn)).rejects.toMatchObject({ retryable: true })
  })
})

test('backoff grows and is capped at five minutes', () => {
  expect([0, 1, 2, 3, 4, 8].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000])
})

describe.skipIf(!TEST_DB)('jobs in PostgreSQL (TEST_DATABASE_URL)', () => {
  const KEYS = ['AUTHENTIK_URL', 'AUTHENTIK_TOKEN']
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]))
  let sql: typeof import('../../db/index')['db']
  let schema: typeof import('../../db/schema')
  let rawSql: typeof import('drizzle-orm')['sql']
  let realFetch: typeof fetch
  let sendMail: ReturnType<typeof spyOn>
  let memberId: number

  beforeAll(async () => {
    // Other test files replace db/index with a stand-in for the whole run
    // (bun shares one module registry); put the real client back
    // and its own client: db/db.ts may already have been loaded with another
    // file's dummy DATABASE_URL, which it keeps for the whole run
    const { drizzle } = await import('drizzle-orm/postgres-js')
    const postgres = (await import('postgres')).default
    schema = await import('../../db/schema')
    const real = { db: drizzle(postgres(TEST_DB as string), { schema }) }
    mock.module('../../db/index', () => ({ ...real, ...schema }))
    mock.module('../../db/db', () => real)
    sql = real.db
    rawSql = (await import('drizzle-orm')).sql
    const mail = await import('../emailService')
    sendMail = spyOn(mail.transporter, 'sendMail').mockResolvedValue({} as never)
    await sql.execute(rawSql.raw('DROP SCHEMA public CASCADE; CREATE SCHEMA public'))
    const dir = new URL('../../db/migrations/', import.meta.url)
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) {
      for (const stmt of readFileSync(new URL(f, dir), 'utf8').split('--> statement-breakpoint')) await sql.execute(rawSql.raw(stmt))
    }
    process.env['AUTHENTIK_URL'] = 'https://idp.example.org'
    resetConfig()
    process.env['AUTHENTIK_TOKEN'] = 'test-token-not-real'
    resetConfig()
    realFetch = globalThis.fetch
  })

  afterEach(async () => {
    globalThis.fetch = realFetch
    sendMail.mockClear()
    await sql.delete(schema.authentikRecoveryJobs)
    await sql.delete(schema.members)
  })

  afterAll(() => {
    sendMail.mockRestore()
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    resetConfig()
  })

  const newMember = async (over: Partial<typeof schema.members.$inferInsert> = {}): Promise<number> => {
    const [m] = await sql
      .insert(schema.members)
      .values({ firstName: 'Max', lastName: 'Muster', membershipStartDate: '2026-01-01', ldapUid: 'max.muster', emailPrivate: 'max@example.org', ...over })
      .returning({ id: schema.members.id })
    memberId = m.id
    return m.id
  }

  const idp = (userPresent: boolean | number): void => {
    globalThis.fetch = (async () => {
      if (typeof userPresent === 'number') return new Response('{}', { status: userPresent })
      return new Response(JSON.stringify({ results: userPresent ? [{ username: 'max.muster' }] : [] }), { status: 200 })
    }) as unknown as typeof fetch
  }
  const rows = (): Promise<(typeof schema.authentikRecoveryJobs.$inferSelect)[]> => sql.select().from(schema.authentikRecoveryJobs)
  const later = (ms = 1000): Date => new Date(Date.now() + ms)

  test('queueing twice keeps one open job', async () => {
    await newMember()
    expect(await enqueueWelcomeMail(memberId)).toBe(true)
    await enqueueWelcomeMail(memberId)
    expect(await rows()).toHaveLength(1)
  })

  test('the mail waits while authentik does not know the user, then goes out once', async () => {
    await newMember()
    await enqueueWelcomeMail(memberId)
    idp(false)
    expect(await runDueJobs(later())).toBe(1)
    expect(sendMail).not.toHaveBeenCalled()
    const [waiting] = await rows()
    expect(waiting).toMatchObject({ status: 'pending', attempts: 1, lastError: 'user not in authentik yet' })

    // inside the lease nothing is due
    expect(await runDueJobs(later())).toBe(0)

    idp(true)
    expect(await runDueJobs(later(10 * 60_000))).toBe(1)
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: 'max@example.org' })
    expect(sendMail.mock.calls[0][0].text).toContain('max.muster')
    expect((await rows())[0]).toMatchObject({ status: 'sent', attempts: 2, lastError: null })
    expect(await runDueJobs(later(20 * 60_000))).toBe(0)
  })

  test('sends the mail anyway when the user never appears', async () => {
    await newMember()
    await enqueueWelcomeMail(memberId)
    idp(false)
    await runDueJobs(later(MAX_AGE_MS + 60_000))
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect((await rows())[0]).toMatchObject({ status: 'sent', lastError: 'user did not appear in authentik in time' })
  })

  test('sends the mail anyway when authentik answers 403', async () => {
    await newMember()
    await enqueueWelcomeMail(memberId)
    idp(403)
    await runDueJobs(later())
    expect(sendMail).toHaveBeenCalledTimes(1)
    expect((await rows())[0]).toMatchObject({ status: 'sent', lastError: 'authentik answered HTTP 403' })
  })

  test('a mail server that is down keeps the job open', async () => {
    await newMember()
    await enqueueWelcomeMail(memberId)
    idp(true)
    sendMail.mockRejectedValueOnce(new Error('smtp down'))
    await runDueJobs(later())
    expect((await rows())[0]).toMatchObject({ status: 'pending', lastError: 'welcome mail not sent, retrying' })
    globalThis.fetch = (async () => {
      throw new Error('authentik must not be asked again')
    }) as unknown as typeof fetch
    await runDueJobs(later(10 * 60_000))
    expect((await rows())[0].status).toBe('sent')
    expect(sendMail).toHaveBeenCalledTimes(2)
  })

  test('a member without uid or address fails the job without a mail', async () => {
    await newMember({ emailPrivate: null })
    await enqueueWelcomeMail(memberId)
    idp(true)
    await runDueJobs(later())
    expect(sendMail).not.toHaveBeenCalled()
    expect((await rows())[0].status).toBe('failed')
  })

  test('deleting the member removes the job', async () => {
    await newMember()
    await enqueueWelcomeMail(memberId)
    await sql.delete(schema.members)
    expect(await rows()).toHaveLength(0)
  })
})
