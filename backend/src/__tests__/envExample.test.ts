// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const example = readFileSync(join(import.meta.dir, '..', '..', '..', '.env.example'), 'utf8')

describe('.env.example', () => {
  // A copied example value long enough to pass the startup checks would run in production
  test.each(['JWT_SECRET', 'POSTGRES_PASSWORD'])('ships no value for %s', (name) => {
    expect(example).toMatch(new RegExp(`^${name}=$`, 'm'))
  })
})
