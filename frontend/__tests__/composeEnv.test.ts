// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Nuxt reads runtimeConfig from NUXT_* variables, but docker-compose.yml
 * lists the frontend's environment one by one: a key compose does not name
 * can't be set in production (see backend/src/__tests__/composeEnv.test.ts).
 */

const ROOT = join(import.meta.dir, '..', '..')

/** runtimeConfig keys whose variable deliberately isn't passed by compose */
const NOT_IN_COMPOSE: Record<string, string> = {
  NUXT_PUBLIC_APP_VERSION: 'baked into the image (frontend/Dockerfile)',
  NUXT_PUBLIC_APP_COMMIT: 'baked into the image (frontend/Dockerfile)',
}

/** apiBaseURL -> API_BASE_URL, the way Nuxt maps keys to variables */
function envName(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toUpperCase()
}

function runtimeConfigVariables(config: Record<string, unknown>, prefix = 'NUXT'): string[] {
  return Object.entries(config).flatMap(([key, value]) => {
    const name = `${prefix}_${envName(key)}`
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? runtimeConfigVariables(value as Record<string, unknown>, name)
      : [name]
  })
}

async function nuxtRuntimeConfig(): Promise<Record<string, unknown>> {
  // nuxt.config.ts uses the auto-imported defineNuxtConfig, which is just
  // the identity outside a Nuxt build
  ;(globalThis as Record<string, unknown>).defineNuxtConfig = (config: unknown): unknown => config
  const { default: config } = await import('../nuxt.config')
  return (config as { runtimeConfig: Record<string, unknown> }).runtimeConfig
}

function composeFrontendVariables(): Set<string> {
  const compose = Bun.YAML.parse(readFileSync(join(ROOT, 'docker-compose.yml'), 'utf8')) as {
    services: { frontend: { environment: string[] | Record<string, unknown> } }
  }
  const environment = compose.services.frontend.environment
  const entries = Array.isArray(environment) ? environment : Object.keys(environment)
  return new Set(entries.map((entry) => entry.split('=')[0]?.trim() as string))
}

describe('docker-compose.yml frontend environment', () => {
  test('maps runtimeConfig keys the way Nuxt does', () => {
    expect(envName('apiBaseURL')).toBe('API_BASE_URL')
    expect(envName('imprintUrl')).toBe('IMPRINT_URL')
  })

  test('passes every runtimeConfig variable', async () => {
    const variables = runtimeConfigVariables(await nuxtRuntimeConfig())
    expect(variables).toContain('NUXT_PUBLIC_API_BASE_URL')

    const passed = composeFrontendVariables()
    const missing = variables.filter((name) => !passed.has(name) && !(name in NOT_IN_COMPOSE))
    expect(missing).toEqual([])
  })
})
