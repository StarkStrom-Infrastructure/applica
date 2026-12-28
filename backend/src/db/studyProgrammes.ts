// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { z } from 'zod'

/**
 * A study programme catalogue (data/study-programmes/*.json) and what
 * importing it changes. Courses are never deleted: records point at them.
 */

const name = z.string().trim().min(1).max(255)

export const StudyProgrammeCatalogue = z.object({
  universities: z.array(z.object({ name, courses: z.array(name).min(1) })).min(1),
})

export type Catalogue = z.infer<typeof StudyProgrammeCatalogue>
export type StoredCourse = { id: number; name: string; university: string | null; active: boolean }

export type ImportPlan = {
  insert: Array<{ name: string; university: string }>
  /** Listed courses: stored without university or retired before */
  update: Array<{ id: number; university: string }>
  /** Offered so far, not in the catalogue: stay stored, aren't offered any more */
  retire: number[]
}

export function planImport(catalogue: Catalogue, stored: StoredCourse[]): ImportPlan {
  const plan: ImportPlan = { insert: [], update: [], retire: [] }
  const listed = new Set<number>()
  const wanted = catalogue.universities.flatMap((u) => u.courses.map((course) => ({ name: course, university: u.name })))

  for (const course of wanted) {
    const find = (university: string | null): StoredCourse | undefined =>
      stored.find((s) => !listed.has(s.id) && s.name === course.name && s.university === university)
    // A row without university is adopted by the first university listing its name
    const match = find(course.university) ?? find(null)
    if (!match) {
      plan.insert.push(course)
      continue
    }
    listed.add(match.id)
    if (match.university !== course.university || !match.active) {
      plan.update.push({ id: match.id, university: course.university })
    }
  }

  plan.retire = stored.filter((s) => s.active && !listed.has(s.id)).map((s) => s.id)
  return plan
}
