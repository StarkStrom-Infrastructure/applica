// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Workflow mistakes that don't fail a run and only show in the published images */

type Step = { id?: string; with?: Record<string, unknown> }
type Workflow = { jobs: Record<string, { steps?: Step[] }> }

const workflow = (name: string): Workflow =>
  Bun.YAML.parse(readFileSync(join(import.meta.dir, '..', '..', '..', '.github', 'workflows', name), 'utf8')) as Workflow

describe('image workflows', () => {
  test.each(['build.yml', 'rebuild.yml'])('%s: no step reads its own outputs in its inputs', (name) => {
    const steps = Object.values(workflow(name).jobs).flatMap((job) => job.steps ?? [])
    const selfReferences = steps.filter((s) => s.id && JSON.stringify(s.with ?? {}).includes(`steps.${s.id}.outputs`))
    expect(selfReferences.map((s) => s.id)).toEqual([])
  })

  // github.sha is the default branch of the scheduled run, not the rebuilt tag
  test('rebuild.yml labels the commit it checked out', () => {
    expect(JSON.stringify(workflow('rebuild.yml').jobs['publish'])).not.toContain('github.sha')
  })
})
