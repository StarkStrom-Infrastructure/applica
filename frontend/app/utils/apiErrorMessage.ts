// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The backend's own words from a failed request, if it sent any. The error's
 * `message` is the request line with its URL, nothing to show a user.
 */
export function apiErrorMessage(err: unknown): string | undefined {
  const message = (err as { data?: { message?: unknown } } | null | undefined)?.data?.message
  return typeof message === 'string' && message.trim() ? message : undefined
}
