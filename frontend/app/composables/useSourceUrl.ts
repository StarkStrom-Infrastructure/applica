// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
const DEFAULT_SOURCE_URL = 'https://github.com/StarkStrom-Infrastructure/applica'

/**
 * Where the source of the running app is (GPL). A fork or a modified
 * installation points at its own with NUXT_PUBLIC_SOURCE_URL, a GitHub-style
 * repository URL (release, commit and LICENSE links are built on it).
 */
export function useSourceUrl(): string {
  const configured = String(useRuntimeConfig().public.sourceUrl ?? '').trim().replace(/\/+$/, '')
  return /^https?:\/\//i.test(configured) ? configured : DEFAULT_SOURCE_URL
}
