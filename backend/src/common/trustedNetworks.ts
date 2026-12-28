// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { getConfig } from '../config'
/**
 * Addresses that are not rate limited.
 *
 * Every limit in this app counts per client address, which assumes one
 * address is roughly one person. That breaks where it matters most: at a
 * club evening everyone registers from the same wifi, and the fifth
 * application in an hour would lock out the sixth.
 *
 * `RATE_LIMIT_TRUSTED_NETWORKS` lists the networks where that assumption is
 * known to be wrong - the club house, the office - as plain addresses or
 * CIDR ranges. Requests from them skip the limiter.
 *
 * What still applies to them: the captcha on the public form, the limit of
 * three open applications per email address, and every permission check.
 * The limiter is a blunt guard against floods from strangers, not the only
 * thing standing between the form and abuse.
 */

type Network = { bytes: Uint8Array; prefix: number }

let cached: { raw: string; networks: Network[] } | null = null

/** 192.0.2.1 -> its four bytes, or null if it isn't an IPv4 address */
function parseIpv4(address: string): Uint8Array | null {
  const parts = address.split('.')
  if (parts.length !== 4) {
    return null
  }

  const bytes = new Uint8Array(4)
  for (let i = 0; i < 4; i++) {
    const part = parts[i]!
    if (!/^\d{1,3}$/.test(part)) {
      return null
    }
    const value = Number(part)
    if (value > 255) {
      return null
    }
    bytes[i] = value
  }
  return bytes
}

/** 2001:db8::1 -> its sixteen bytes, `::` expanded */
function parseIpv6(address: string): Uint8Array | null {
  if (!address.includes(':')) {
    return null
  }

  const [head, tail, ...rest] = address.split('::')
  if (rest.length > 0) {
    return null
  }

  const left = head ? head.split(':') : []
  const right = tail !== undefined && tail ? tail.split(':') : []

  // A trailing IPv4 part, as in ::ffff:192.0.2.1
  const groups: string[] = []
  for (const group of [...left, ...right]) {
    if (group.includes('.')) {
      const v4 = parseIpv4(group)
      if (!v4) {
        return null
      }
      groups.push(((v4[0]! << 8) | v4[1]!).toString(16), ((v4[2]! << 8) | v4[3]!).toString(16))
    } else {
      groups.push(group)
    }
  }

  const leftCount = left.length + (left.some((g) => g.includes('.')) ? 1 : 0)
  const missing = 8 - groups.length
  if (tail === undefined && missing !== 0) {
    return null // no `::`, so it must be complete
  }
  if (missing < 0) {
    return null
  }

  const full = [...groups.slice(0, leftCount), ...Array(missing).fill('0'), ...groups.slice(leftCount)]
  const bytes = new Uint8Array(16)
  for (let i = 0; i < 8; i++) {
    const group = full[i] ?? '0'
    if (!/^[0-9a-f]{1,4}$/i.test(group)) {
      return null
    }
    const value = parseInt(group, 16)
    bytes[i * 2] = value >> 8
    bytes[i * 2 + 1] = value & 0xff
  }
  return bytes
}

function parseAddress(address: string): Uint8Array | null {
  return parseIpv4(address) ?? parseIpv6(address)
}

/**
 * What a limit counts by: the IPv4 address, or for IPv6 the /64. That is what
 * one connection gets, and it can change its address within it at will.
 */
export function rateLimitKey(address: string): string {
  const bytes = parseIpv6(address.split('%')[0]!)
  if (!bytes) return address
  // ::ffff:192.0.2.1 is an IPv4 client, not part of one large /64
  if (bytes.subarray(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return bytes.subarray(12).join('.')
  }
  const groups = [0, 2, 4, 6].map((i) => ((bytes[i]! << 8) | bytes[i + 1]!).toString(16))
  return `${groups.join(':')}::/64`
}

/** "192.0.2.0/24", "2001:db8::/32" or a single address */
export function parseNetwork(entry: string): Network | null {
  const [address, prefixPart] = entry.trim().split('/')
  if (!address) {
    return null
  }

  const bytes = parseAddress(address)
  if (!bytes) {
    return null
  }

  const fullPrefix = bytes.length * 8
  if (prefixPart === undefined) {
    return { bytes, prefix: fullPrefix }
  }

  const prefix = Number(prefixPart)
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > fullPrefix) {
    return null
  }
  return { bytes, prefix }
}

function inNetwork(address: Uint8Array, network: Network): boolean {
  // An IPv4 address is never inside an IPv6 range, and the other way round
  if (address.length !== network.bytes.length) {
    return false
  }

  const wholeBytes = network.prefix >> 3
  for (let i = 0; i < wholeBytes; i++) {
    if (address[i] !== network.bytes[i]) {
      return false
    }
  }

  const remainingBits = network.prefix & 7
  if (remainingBits === 0) {
    return true
  }

  const mask = (0xff << (8 - remainingBits)) & 0xff
  return (address[wholeBytes]! & mask) === (network.bytes[wholeBytes]! & mask)
}

export function trustedNetworks(): Network[] {
  const raw = getConfig().http.trustedNetworks

  if (!cached || cached.raw !== raw) {
    const networks: Network[] = []
    for (const entry of raw.split(',').map((e) => e.trim()).filter(Boolean)) {
      const network = parseNetwork(entry)
      if (network) {
        networks.push(network)
      } else {
        // Logged once per change, not per request
        console.warn(
          JSON.stringify({
            timestamp: new Date().toISOString(),
            level: 'warn',
            message: 'Ignoring an unreadable entry in RATE_LIMIT_TRUSTED_NETWORKS',
            meta: { entry },
          })
        )
      }
    }
    cached = { raw, networks }
  }

  return cached.networks
}

/** True when this address is exempt from the per-address limits */
export function isTrustedAddress(address: string | undefined): boolean {
  if (!address) {
    return false
  }

  const networks = trustedNetworks()
  if (networks.length === 0) {
    return false
  }

  const bytes = parseAddress(address)
  return bytes ? networks.some((network) => inNetwork(bytes, network)) : false
}
