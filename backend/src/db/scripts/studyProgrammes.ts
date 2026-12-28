// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync } from 'node:fs'
import { eq, inArray } from 'drizzle-orm'
import { db } from '../db'
import { courses } from '../schema'
import { logger } from '../../common/logger'
import { planImport, StudyProgrammeCatalogue } from '../studyProgrammes'

/**
 * Sets the courses of study offered in the forms from a catalogue file:
 *
 *   bun run db:study-programmes data/study-programmes/augsburg.json           # dry run
 *   bun run db:study-programmes data/study-programmes/augsburg.json --apply
 *
 * See docs/5-deployment.md#courses-of-study.
 */

const USAGE = 'Usage: bun run db:study-programmes <catalogue.json> [--apply]'

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const apply = args.includes('--apply')
  const [file, ...rest] = args.filter((a) => a !== '--apply')
  if (!file || file.startsWith('-') || rest.length > 0) {
    console.error(USAGE)
    process.exit(2)
  }

  try {
    const catalogue = StudyProgrammeCatalogue.parse(JSON.parse(readFileSync(file, 'utf8')))
    await db.transaction(async (tx) => {
      const stored = await tx.select().from(courses).orderBy(courses.id).for('update')
      const plan = planImport(catalogue, stored)

      console.log(`add ${plan.insert.length}, update ${plan.update.length}, retire ${plan.retire.length}`)
      for (const course of stored.filter((c) => plan.retire.includes(c.id))) console.log(`  retire: ${course.name}`)
      if (!apply) {
        console.log('Dry run, nothing written. Repeat with --apply.')
        return
      }

      const now = new Date()
      if (plan.insert.length > 0) await tx.insert(courses).values(plan.insert)
      for (const { id, university } of plan.update) {
        await tx.update(courses).set({ university, active: true, updatedAt: now }).where(eq(courses.id, id))
      }
      if (plan.retire.length > 0) {
        await tx.update(courses).set({ active: false, updatedAt: now }).where(inArray(courses.id, plan.retire))
      }
    })
  } catch (err) {
    logger.error('Study programme import failed', { err: String(err) })
    process.exit(1)
  }

  process.exit(0)
}

main()
