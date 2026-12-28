// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Failed password logins per account, whatever address they come from.
 *
 * An account with `max` failures in the window is not locked, or anyone
 * could keep somebody else out. Every address keeps a few attempts of its
 * own (`PER_SOURCE`), so failures of others never take the owner's away; only
 * an address that used up its own gets refused until the window ends.
 *
 * The caller applies this only where the client address can be told apart.
 */

/** Failures an address may have on an account over the limit: a typo or two */
const PER_SOURCE = 3

/** Bounds of the in-memory map; the oldest entry makes room */
const MAX_ACCOUNTS = 10_000
const MAX_SOURCES = 1_000

function makeRoom(map: Map<string, unknown>, max: number): void {
  if (map.size >= max) map.delete(map.keys().next().value!)
}

type Account = { reset: number; failures: number; bySource: Map<string, number> }

export type LoginAttempt = {
  allowed: boolean
  /** Take the attempt back: it counts as failed until this is called */
  succeeded: () => void
}

export function loginFailureLimit(
  max: number,
  windowMs: number,
  bounds = { accounts: MAX_ACCOUNTS, sources: MAX_SOURCES }
): (account: string, source: string) => LoginAttempt {
  const accounts = new Map<string, Account>()

  const cleanup = setInterval(() => {
    const now = Date.now()
    for (const [name, entry] of accounts) {
      if (now > entry.reset) accounts.delete(name)
    }
  }, windowMs)
  cleanup.unref?.()

  return (name, source) => {
    // Names are up to a few hundred characters, and unknown ones count too
    const account = name.slice(0, 256)
    const now = Date.now()
    let entry = accounts.get(account)
    if (!entry || now > entry.reset) {
      entry = { reset: now + windowMs, failures: 0, bySource: new Map() }
      accounts.delete(account)
      makeRoom(accounts, bounds.accounts)
      accounts.set(account, entry)
    }

    if (entry.failures >= max && (entry.bySource.get(source) ?? 0) >= PER_SOURCE) {
      return { allowed: false, succeeded: (): void => {} }
    }

    // Counted before the password is checked, so parallel attempts count too
    const current = entry
    current.failures += 1
    const before = current.bySource.get(source)
    if (before === undefined) makeRoom(current.bySource, bounds.sources)
    current.bySource.set(source, (before ?? 0) + 1)

    return {
      allowed: true,
      succeeded: (): void => {
        current.failures -= 1
        const left = (current.bySource.get(source) ?? 1) - 1
        if (left > 0) current.bySource.set(source, left)
        else current.bySource.delete(source)
      },
    }
  }
}
