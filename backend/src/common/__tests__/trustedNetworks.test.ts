// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test, afterEach } from 'bun:test'
import { resetConfig } from '../../config'
import { isTrustedAddress, parseNetwork } from '../trustedNetworks'

function withNetworks(value: string, fn: () => void): void {
  process.env['RATE_LIMIT_TRUSTED_NETWORKS'] = value
  resetConfig()
  try {
    fn()
  } finally {
    delete process.env['RATE_LIMIT_TRUSTED_NETWORKS']
    resetConfig()
  }
}

afterEach(() => {
  delete process.env['RATE_LIMIT_TRUSTED_NETWORKS']
  resetConfig()
})

describe('nothing configured', () => {
  test('no address is trusted', () => {
    expect(isTrustedAddress('192.0.2.1')).toBe(false)
    expect(isTrustedAddress(undefined)).toBe(false)
  })
})

describe('a single address', () => {
  test('matches itself and nothing else', () => {
    withNetworks('192.0.2.10', () => {
      expect(isTrustedAddress('192.0.2.10')).toBe(true)
      expect(isTrustedAddress('192.0.2.11')).toBe(false)
    })
  })
})

describe('IPv4 ranges', () => {
  test('a /24 covers its last octet', () => {
    withNetworks('192.0.2.0/24', () => {
      expect(isTrustedAddress('192.0.2.0')).toBe(true)
      expect(isTrustedAddress('192.0.2.255')).toBe(true)
      expect(isTrustedAddress('192.0.3.1')).toBe(false)
    })
  })

  test('a prefix that is not a whole number of bytes', () => {
    // 203.0.113.0/26 is .0 to .63
    withNetworks('203.0.113.0/26', () => {
      expect(isTrustedAddress('203.0.113.63')).toBe(true)
      expect(isTrustedAddress('203.0.113.64')).toBe(false)
    })
  })

  test('/32 is one address, /0 is everything', () => {
    withNetworks('203.0.113.5/32', () => {
      expect(isTrustedAddress('203.0.113.5')).toBe(true)
      expect(isTrustedAddress('203.0.113.6')).toBe(false)
    })
    withNetworks('0.0.0.0/0', () => {
      expect(isTrustedAddress('198.51.100.7')).toBe(true)
    })
  })

  test('a private range, which is what a club wifi looks like from inside', () => {
    withNetworks('10.0.0.0/8', () => {
      expect(isTrustedAddress('10.42.13.9')).toBe(true)
      expect(isTrustedAddress('11.0.0.1')).toBe(false)
    })
  })
})

describe('IPv6 ranges', () => {
  test('a /32 matches on the first two groups', () => {
    withNetworks('2001:db8::/32', () => {
      expect(isTrustedAddress('2001:db8::1')).toBe(true)
      expect(isTrustedAddress('2001:db8:dead:beef::9')).toBe(true)
      expect(isTrustedAddress('2001:db9::1')).toBe(false)
    })
  })

  test('a full address without a prefix', () => {
    withNetworks('2001:db8::1', () => {
      expect(isTrustedAddress('2001:db8::1')).toBe(true)
      expect(isTrustedAddress('2001:db8::2')).toBe(false)
    })
  })
})

describe('the two families do not mix', () => {
  test('an IPv4 address is not inside an IPv6 range, or the other way round', () => {
    withNetworks('2001:db8::/32', () => {
      expect(isTrustedAddress('192.0.2.1')).toBe(false)
    })
    withNetworks('0.0.0.0/0', () => {
      expect(isTrustedAddress('2001:db8::1')).toBe(false)
    })
  })
})

describe('several entries', () => {
  test('any one of them is enough', () => {
    withNetworks('10.0.0.0/8, 203.0.113.0/24 ,2001:db8::/32', () => {
      expect(isTrustedAddress('10.1.2.3')).toBe(true)
      expect(isTrustedAddress('203.0.113.9')).toBe(true)
      expect(isTrustedAddress('2001:db8::5')).toBe(true)
      expect(isTrustedAddress('198.51.100.1')).toBe(false)
    })
  })

  test('an unreadable entry is skipped, the rest still works', () => {
    withNetworks('not-an-address, 203.0.113.0/24', () => {
      expect(isTrustedAddress('203.0.113.9')).toBe(true)
    })
  })

  test('a prefix out of range is refused rather than silently widened', () => {
    expect(parseNetwork('192.0.2.0/33')).toBeNull()
    expect(parseNetwork('192.0.2.0/-1')).toBeNull()
    expect(parseNetwork('999.0.2.0/24')).toBeNull()
    expect(parseNetwork('')).toBeNull()
  })
})

describe('rubbish in', () => {
  test('is not trusted', () => {
    withNetworks('203.0.113.0/24', () => {
      expect(isTrustedAddress('unknown')).toBe(false)
      expect(isTrustedAddress('')).toBe(false)
      expect(isTrustedAddress('203.0.113')).toBe(false)
    })
  })
})
