import { describe, expect, test, afterEach } from 'bun:test'
import { logger } from '../logger'

/** Catches what the logger writes, so the line itself can be inspected */
function capture(fn: () => void): string {
  const original = console.error
  let line = ''
  console.error = (out: string): void => {
    line = out
  }
  try {
    fn()
  } finally {
    console.error = original
  }
  return line
}

afterEach(() => {
  delete process.env['LOG_LEVEL']
})

describe('redaction', () => {
  // Guards the leak fixed in #90: member creation logs the whole incoming
  // object, which carries the bank details in clear text
  test('bank details never reach the line', () => {
    const line = capture(() =>
      logger.error('Failed to create member', {
        data: { firstName: 'Leak', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' },
      })
    )

    expect(line).not.toContain('DE89370400440532013000')
    expect(line).not.toContain('COBADEFFXXX')
    expect(JSON.parse(line).meta.data.iban).toBe('[redacted]')
    expect(JSON.parse(line).meta.data.bic).toBe('[redacted]')
  })

  test('everything else stays, or the line is useless for debugging', () => {
    const line = capture(() =>
      logger.error('Failed to create member', { data: { firstName: 'Leak', courseId: 999999 } })
    )

    const meta = JSON.parse(line).meta
    expect(meta.data.firstName).toBe('Leak')
    expect(meta.data.courseId).toBe(999999)
  })

  test('nested and inside arrays too', () => {
    const line = capture(() =>
      logger.error('x', { outer: { inner: { password: 'hunter2' } }, list: [{ token: 'abc' }] })
    )

    expect(line).not.toContain('hunter2')
    expect(line).not.toContain('abc')
  })

  test('the key is matched whatever its casing', () => {
    const line = capture(() => logger.error('x', { IBAN: 'DE89', CaptchaToken: 'zzz' }))

    expect(line).not.toContain('DE89')
    expect(line).not.toContain('zzz')
  })

  test('an Error keeps its message', () => {
    const line = capture(() => logger.error('x', { err: new Error('connection refused') }))

    expect(line).toContain('connection refused')
  })

  test('a cycle does not hang the process', () => {
    const cyclic: Record<string, unknown> = { name: 'a' }
    cyclic['self'] = cyclic

    // Depth-limited rather than cycle-tracking: it must simply terminate
    expect(() => capture(() => logger.error('x', { cyclic }))).not.toThrow()
  })
})

describe('levels', () => {
  test('debug is silent by default', () => {
    const original = console.debug
    let called = false
    console.debug = (): void => {
      called = true
    }
    try {
      logger.debug('noisy')
    } finally {
      console.debug = original
    }

    expect(called).toBe(false)
  })
})

describe('URLs in the meta', () => {
  // Whatever the key is called: the member validation hook logs `url`, error
  // messages may quote the URL they failed on
  test('secret query parameters are masked in any string', () => {
    const line = capture(() =>
      logger.error('x', {
        url: 'https://portal.example.org/api/membership-applications/confirm?token=s3cr3t-value&a=1',
        err: new Error('request to https://idp.example.org/token?code=c0de-value failed'),
      })
    )

    expect(line).not.toContain('s3cr3t-value')
    expect(line).not.toContain('c0de-value')

    const meta = JSON.parse(line).meta
    expect(meta.url).toBe('https://portal.example.org/api/membership-applications/confirm?token=[redacted]&a=1')
    expect(meta.err.message).toBe('request to https://idp.example.org/token?code=[redacted] failed')
  })
})
