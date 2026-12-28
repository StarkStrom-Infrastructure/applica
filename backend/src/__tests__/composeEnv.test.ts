// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * docker-compose.yml lists the backend's environment one by one, so a
 * variable set in .env only reaches the container if compose names it.
 * Forgetting one fails silently: the backend runs on its default, whatever
 * .env says.
 */

const ROOT = join(import.meta.dir, '..', '..', '..')
const SRC = join(ROOT, 'backend', 'src')

/** Read by the backend but deliberately not passed through compose */
const NOT_IN_COMPOSE: Record<string, string> = {
  NODE_ENV: 'set to production by the image (backend/Dockerfile)',
}

/** Read by the backend but deliberately not in docs/4-configuration.md */
const NOT_DOCUMENTED: Record<string, string> = {
  NODE_ENV: 'set by the image, not meant to be changed',
}

const ENV_READ = [
  /process\.env\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\]/g,
  /process\.env\.([A-Z][A-Z0-9_]*)/g,
]

// src/config.ts reads the environment through the keys of its schema
const CONFIG = join(SRC, 'config.ts')
const SCHEMA_KEYS = /^ {2}([A-Z][A-Z0-9_]*): /gm

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : []
  })
}

function variablesReadByBackend(): Set<string> {
  const names = new Set<string>()
  for (const file of sourceFiles(SRC)) {
    const code = readFileSync(file, 'utf8')
    for (const pattern of ENV_READ) {
      for (const match of code.matchAll(pattern)) names.add(match[1] as string)
    }
    if (file === CONFIG) {
      for (const match of code.matchAll(SCHEMA_KEYS)) names.add(match[1] as string)
    }
  }
  return names
}

function composeBackendVariables(): Set<string> {
  const compose = Bun.YAML.parse(readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8')) as {
    services: { backend: { environment: string[] | Record<string, unknown> } }
  }
  const environment = compose.services.backend.environment
  const entries = Array.isArray(environment) ? environment : Object.keys(environment)
  return new Set(entries.map((entry) => entry.split('=')[0]?.trim() as string))
}

const read = variablesReadByBackend()

describe('docker-compose.yml backend environment', () => {
  test('finds the variables the backend reads', () => {
    // Guards the scan itself: if the patterns stop matching, the checks
    // below would pass on an empty list
    expect(read.has('TRUST_PROXY')).toBe(true)
    expect(read.has('LDAP_URL')).toBe(true)
  })

  test('passes every variable the backend reads', () => {
    const passed = composeBackendVariables()
    const missing = [...read].filter((name) => !passed.has(name) && !(name in NOT_IN_COMPOSE))
    expect(missing).toEqual([])
  })

  test('passes nothing the backend does not read', () => {
    const stale = [...composeBackendVariables()].filter((name) => !read.has(name))
    expect(stale).toEqual([])
  })

  test('every variable is documented in docs/4-configuration.md', () => {
    const docs = readFileSync(join(ROOT, 'docs', '4-configuration.md'), 'utf8')
    const undocumented = [...read].filter(
      (name) => !docs.includes(`\`${name}\``) && !(name in NOT_DOCUMENTED)
    )
    expect(undocumented).toEqual([])
  })
})
