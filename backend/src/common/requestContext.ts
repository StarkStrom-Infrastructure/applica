// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { AsyncLocalStorage } from 'node:async_hooks'

// The id of the request being handled, so code without a Hono context
// (the audit log) can still tie its entries to the request log lines.
const storage = new AsyncLocalStorage<string>()

export const runWithRequestId = <T>(id: string, fn: () => T): T => storage.run(id, fn)
export const currentRequestId = (): string | undefined => storage.getStore()
