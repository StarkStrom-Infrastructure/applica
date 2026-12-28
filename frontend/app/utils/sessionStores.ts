// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { getActivePinia } from 'pinia'
import type { Pinia } from 'pinia'

type Disposable = { $dispose: () => void }

/**
 * Drops every store except `keep`, so the next account signing in on this tab
 * starts without the previous one's member lists, permissions and own record.
 */
export function dropSessionStores(keep: string, pinia: Pinia | undefined = getActivePinia()): void {
  if (!pinia) return
  const stores = (pinia as unknown as { _s: Map<string, Disposable> })._s
  for (const id of Object.keys(pinia.state.value)) {
    if (id === keep) continue
    stores.get(id)?.$dispose()
    // Disposing keeps the state, which a new store would pick up again
    Reflect.deleteProperty(pinia.state.value, id)
  }
}
