// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Context } from 'hono'
import { getConnInfo } from '@hono/bun'
import { getConfig } from '../config'

/**
 * The address a request really came from.
 *
 * `X-Forwarded-For` and its siblings are just request headers: anyone can
 * set them to anything. Trusting them blindly means every per-IP limit in
 * this app can be walked around by sending a different value each time -
 * including the ten-per-minute limit on the login route, which is what keeps
 * someone from guessing passwords against LDAP.
 *
 * So the socket address is what counts, unless the deployment says it sits
 * behind a reverse proxy (`TRUST_PROXY=true`). It then takes the *last*
 * entry of the chain, which is the one the proxy itself appended - the
 * entries before it come from the client and can be invented.
 *
 * This assumes exactly one trusted proxy in front of the backend, which is
 * how the portal is deployed (see docs/5-deployment.md).
 */
export function trustProxy(): boolean {
  return getConfig().http.trustProxy
}

export function clientIp(c: Context): string | undefined {
  if (trustProxy()) {
    const forwarded = c.req.header('x-forwarded-for')
    if (forwarded) {
      const chain = forwarded.split(',').map((part) => part.trim()).filter(Boolean)
      const last = chain[chain.length - 1]
      if (last) {
        return normalise(last)
      }
    }

    const direct = c.req.header('x-real-ip') || c.req.header('cf-connecting-ip')
    if (direct) {
      return normalise(direct.trim())
    }
  }

  try {
    return normalise(getConnInfo(c).remote.address)
  } catch {
    // Not running on Bun (tests): no socket address to be had
    return undefined
  }
}

/**
 * A socket accepting IPv4 on a dual-stack listener reports the address as
 * `::ffff:192.0.2.1`. Tools that act on these logs - CrowdSec, fail2ban -
 * want the plain `192.0.2.1`, and so does anyone reading them.
 */
function normalise(address: string | undefined): string | undefined {
  if (!address) {
    return undefined
  }

  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address)
  return mapped ? mapped[1] : address
}
