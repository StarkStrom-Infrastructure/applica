import { describe, expect, test, spyOn, beforeEach, afterAll } from 'bun:test'
import { resetConfig } from '../../config'
import { Hono } from 'hono'
import { signToken } from '../../common/jwt'

/**
 * Instruction routes: who may sign, confirm, record paper entries and manage
 * instructions. LDAP groups are stand-ins, the service is spied.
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
  LDAP_MEMBER_GROUP_DN: 'cn=members,dc=example,dc=org',
  INSTRUCTION_CONFIRMER_GROUPS: 'cn=instructors,dc=example,dc=org',
  MEMBER_SELF_SERVICE: 'true',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
  FRONTEND_ORIGIN: 'https://portal.example.org',
  TRUST_PROXY: 'true',
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
})) {
  if (process.env[key] === undefined) {
    process.env[key] = value
    setForThisFile.push(key)
  }
}
resetConfig()
const SECRET = process.env['JWT_SECRET'] as string

const groups: Record<string, string[]> = {
  'cn=board,dc=example,dc=org': ['boss'],
  'cn=leaders,dc=example,dc=org': ['lead'],
  'cn=instructors,dc=example,dc=org': ['inst'],
  'cn=members,dc=example,dc=org': ['mia', 'inst'],
}

const { overrideLdap } = await import('../../ldap')
const restoreLdap = overrideLdap({
  getLdapClient: async (): Promise<never> => ({
    search: async (dn: string, opts: { filter: string }): Promise<unknown> => {
      const uid = /\(memberuid=(.*)\)/i.exec(opts.filter)?.[1] ?? ''
      return { searchEntries: (groups[dn] ?? []).includes(uid) ? [{ dn }] : [] }
    },
    unbind: async (): Promise<void> => undefined,
  }) as never,
  createLdapClient: async (): Promise<never> => {
    throw new Error('not in this test')
  },
  safeUnbind: async (): Promise<void> => undefined,
})

const { overrideDb } = await import('../../db/db')
const restoreDb = overrideDb({ insert: () => ({ values: (): Promise<void> => Promise.resolve() }) })

const service = await import('../../services/instructionService')
const memberService = await import('../../services/memberService')
const calls: Record<string, unknown[][]> = {}
const record = (name: string, result: unknown) => (...args: unknown[]): Promise<unknown> => {
  ;(calls[name] ??= []).push(args)
  return Promise.resolve(result)
}
const spies = [
  spyOn(service, 'listPendingConfirmations').mockImplementation(record('pending', []) as never),
  spyOn(service, 'confirmAcknowledgement').mockImplementation(record('confirm', { memberId: 5, instructionId: 1 }) as never),
  spyOn(service, 'recordPaperEntry').mockImplementation(record('paper', { id: 9, version: 1 }) as never),
  spyOn(service, 'listInstructions').mockImplementation(record('list', []) as never),
  spyOn(service, 'signInstruction').mockImplementation(record('sign', { id: 1, version: 1 }) as never),
  spyOn(service, 'listOwnInstructions').mockImplementation(record('own', []) as never),
  spyOn(memberService, 'findOwnRow').mockImplementation((async (uid: string) => ({ id: uid === 'mia' ? 42 : 43, ldapUid: uid })) as never),
]

const { instructions, me } = await import('../index')
const app = new Hono().basePath('/api')
app.route('/', instructions.app)
app.route('/', me.app)

afterAll(() => {
  restoreLdap()
  restoreDb()
  for (const s of spies) s.mockRestore()
  for (const key of setForThisFile) delete process.env[key]
  resetConfig()
})
beforeEach(() => {
  for (const k of Object.keys(calls)) delete calls[k]
})

const exp = (): number => Math.floor(Date.now() / 1000) + 600
const token = (uid: string, member = false): Promise<string> =>
  signToken({ sub: uid, name: uid, ...(member ? { role: 'member' as const } : {}), exp: exp() }, SECRET)

let n = 0
async function call(method: string, path: string, as: string, member: boolean, body?: unknown): Promise<Response> {
  n += 1
  return Promise.resolve(
    app.request(path, {
      method,
      headers: {
        'x-forwarded-for': `198.51.100.${n % 250}`,
        'content-type': 'application/json',
        authorization: `Bearer ${await token(as, member)}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  )
}

// A 1x1 PNG header is all the validation needs (no decoding)
const PNG = (): string => {
  const head = Buffer.alloc(8 + 8 + 13)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head)
  head.writeUInt32BE(13, 8)
  head.write('IHDR', 12, 'ascii')
  head.writeUInt32BE(10, 16)
  head.writeUInt32BE(10, 20)
  return `data:image/png;base64,${head.toString('base64')}`
}

describe('confirming', () => {
  test('a plain member cannot see or confirm', async () => {
    expect((await call('GET', '/api/instructions/confirmations', 'mia', true)).status).toBe(403)
    expect((await call('POST', '/api/instructions/confirmations/1/confirm', 'mia', true)).status).toBe(403)
    expect(calls['confirm']).toBeUndefined()
  })

  test('an instructor with a member token and the board may', async () => {
    expect((await call('GET', '/api/instructions/confirmations', 'inst', true)).status).toBe(200)
    expect((await call('POST', '/api/instructions/confirmations/1/confirm', 'inst', true)).status).toBe(200)
    expect(calls['confirm']?.[0]).toEqual([1, 'inst'])
    expect((await call('POST', '/api/instructions/confirmations/2/confirm', 'boss', false)).status).toBe(200)
  })

  test('a field leader who is not an instructor may not', async () => {
    expect((await call('POST', '/api/instructions/confirmations/1/confirm', 'lead', false)).status).toBe(403)
  })

  test('confirming your own signature is refused', async () => {
    spyOn(service, 'confirmAcknowledgement').mockRejectedValueOnce(new service.InstructionError('self_confirm', 'no'))
    const res = await call('POST', '/api/instructions/confirmations/1/confirm', 'inst', true)
    expect(res.status).toBe(403)
    expect(((await res.json()) as { code: string }).code).toBe('self_confirm')
  })

  test('confirming or rejecting a signature of an old version is a 409', async () => {
    const stale = new service.InstructionError('stale_version', 'old')
    spyOn(service, 'confirmAcknowledgement').mockRejectedValueOnce(stale)
    expect((await call('POST', '/api/instructions/confirmations/1/confirm', 'inst', true)).status).toBe(409)
    const reject = spyOn(service, 'rejectAcknowledgement').mockRejectedValueOnce(stale)
    expect((await call('POST', '/api/instructions/confirmations/1/reject', 'inst', true)).status).toBe(409)
    reject.mockRestore()
  })
})

describe('board only', () => {
  test('management and paper entries need the board', async () => {
    for (const [method, path, body] of [
      ['GET', '/api/instructions', undefined],
      ['POST', '/api/instructions', { name: 'X' }],
      ['POST', '/api/instructions/members/5/paper', { instructionId: 1, receivedOn: '2026-01-02' }],
      ['DELETE', '/api/instructions/paper/3', undefined],
    ] as const) {
      expect((await call(method, path, 'lead', false, body)).status).toBe(403)
      expect((await call(method, path, 'inst', true, body)).status).toBe(403)
    }
    expect(calls['paper']).toBeUndefined()
  })

  test('the board records a paper entry, audited under its uid', async () => {
    const res = await call('POST', '/api/instructions/members/5/paper', 'boss', false, { instructionId: 1, receivedOn: '2026-01-02', note: 'Workshop day' })
    expect(res.status).toBe(201)
    expect(calls['paper']?.[0]).toEqual([5, { instructionId: 1, receivedOn: '2026-01-02', note: 'Workshop day' }, 'boss'])
  })

  test('a paper date in the future is refused', async () => {
    const res = await call('POST', '/api/instructions/members/5/paper', 'boss', false, { instructionId: 1, receivedOn: '2999-01-01' })
    expect(res.status).toBe(400)
  })

  test('a paper date that does not exist is refused, on create and update', async () => {
    for (const receivedOn of ['2026-02-30', '2026-13-01', '2026-04-31']) {
      expect((await call('POST', '/api/instructions/members/5/paper', 'boss', false, { instructionId: 1, receivedOn })).status).toBe(400)
      expect((await call('PUT', '/api/instructions/paper/3', 'boss', false, { receivedOn })).status).toBe(400)
    }
    expect(calls['paper']).toBeUndefined()
  })
})

describe('signing', () => {
  test('a member signs for their own record only', async () => {
    const res = await call('POST', '/api/me/instructions/7/sign', 'mia', true, { version: 1, signaturePng: PNG(), signedPlace: 'Munich' })
    expect(res.status).toBe(201)
    expect(calls['sign']?.[0]?.[0]).toBe(42)
    expect(calls['sign']?.[0]?.[1]).toBe(7)
  })

  test('the signature is validated like the application', async () => {
    for (const bad of ['', 'data:image/jpeg;base64,AAAA', 'data:image/png;base64,AAAA', 'x'.repeat(10)]) {
      const res = await call('POST', '/api/me/instructions/7/sign', 'mia', true, { version: 1, signaturePng: bad, signedPlace: 'Munich' })
      expect(res.status).toBe(400)
    }
    expect((await call('POST', '/api/me/instructions/7/sign', 'mia', true, { version: 1, signaturePng: PNG(), signedPlace: '' })).status).toBe(400)
    expect(calls['sign']).toBeUndefined()
  })

  test('a body naming another member is refused', async () => {
    const res = await call('POST', '/api/me/instructions/7/sign', 'mia', true, { version: 1, signaturePng: PNG(), signedPlace: 'M', memberId: 43 })
    expect(res.status).toBe(400)
  })
})

describe('field leaders (area leads)', () => {
  test('may read the overview and the CSV', async () => {
    spyOn(service, 'overview').mockResolvedValue({ instructions: [], rows: [] })
    expect((await call('GET', '/api/instructions/overview?missing=true', 'lead', false)).status).toBe(200)
    expect((await call('GET', '/api/instructions/overview.csv', 'lead', false)).status).toBe(200)
  })

  test('cannot mutate, confirm, or fetch records and paper entries', async () => {
    for (const [method, path, body] of [
      ['POST', '/api/instructions', { name: 'X' }],
      ['PUT', '/api/instructions/1', { name: 'X' }],
      ['POST', '/api/instructions/1/assignments', { memberId: 5 }],
      ['DELETE', '/api/instructions/1/assignments/5', undefined],
      ['POST', '/api/instructions/members/5/paper', { instructionId: 1, receivedOn: '2026-01-02' }],
      ['GET', '/api/instructions/members/5/paper', undefined],
      ['GET', '/api/instructions/records/1/pdf', undefined],
      ['GET', '/api/instructions/confirmations', undefined],
      ['POST', '/api/instructions/confirmations/1/confirm', undefined],
    ] as const) {
      expect((await call(method, path, 'lead', false, body)).status).toBe(403)
    }
  })

  test('record ids (for the PDF) reach the board only', async () => {
    const cell = { status: 'done' as const, validUntil: null, confirmedAt: null, recordId: 11 }
    const ov = spyOn(service, 'overview').mockImplementation(async () => ({
      instructions: [{ id: 1, name: 'W', version: 1 }],
      rows: [{ memberId: 5, firstName: 'E', lastName: 'M', membershipNumber: '1', cells: { 1: { ...cell } } }],
    }))
    type Body = { rows: { cells: Record<number, { recordId: number | null }> }[] }
    const cellOf = async (as: string): Promise<number | null | undefined> =>
      ((await (await call('GET', '/api/instructions/overview', as, false)).json()) as Body).rows[0]?.cells[1]?.recordId
    expect(await cellOf('lead')).toBeNull()
    expect(await cellOf('boss')).toBe(11)
    ov.mockRestore()
  })

  test('the board PDF download is audited', async () => {
    const pdf = await import('../../services/pdfService')
    const { logger } = await import('../../common/logger')
    const gen = spyOn(pdf, 'generateInstructionRecordPdf').mockResolvedValue({ doc: new Uint8Array([37, 80, 68, 70]), memberId: 5, instructionId: 1 })
    const info = spyOn(logger, 'info')
    const res = await call('GET', '/api/instructions/records/11/pdf', 'boss', false)
    expect(res.status).toBe(200)
    expect(info).toHaveBeenCalledWith('AUDIT: Instruction event', expect.objectContaining({ action: 'INSTRUCTION_RECORD_READ', instructionId: 1, memberId: 5, recordId: 11, operator: 'boss' }))
    gen.mockRestore()
    info.mockRestore()
  })

  test('a plain member may not read the overview', async () => {
    expect((await call('GET', '/api/instructions/overview', 'mia', true)).status).toBe(403)
    expect((await call('GET', '/api/instructions/overview.csv', 'mia', true)).status).toBe(403)
  })

  test('access reports viewer for field leaders only', async () => {
    expect(await (await call('GET', '/api/instructions/access', 'lead', false)).json()).toEqual({ board: false, instructor: false, viewer: true })
    expect(await (await call('GET', '/api/instructions/access', 'mia', true)).json()).toEqual({ board: false, instructor: false, viewer: false })
  })
})
