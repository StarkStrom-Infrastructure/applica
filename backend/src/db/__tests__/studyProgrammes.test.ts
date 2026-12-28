// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { planImport, StudyProgrammeCatalogue, type StoredCourse } from '../studyProgrammes'
import augsburg from '../../../data/study-programmes/augsburg.json'

const catalogue = {
  universities: [
    { name: 'A', courses: ['Informatik (B.Sc.)', 'Physik (B.Sc.)'] },
    { name: 'B', courses: ['Informatik (B.Sc.)'] },
  ],
}

const row = (id: number, name: string, university: string | null = null, active = true): StoredCourse => ({ id, name, university, active })

describe('study programme import', () => {
  test('adopts stored courses, so records keep pointing at them', () => {
    const plan = planImport(catalogue, [row(1, 'Informatik (B.Sc.)'), row(2, 'Old course (B.Eng.)')])
    expect(plan.update).toEqual([{ id: 1, university: 'A' }])
    expect(plan.insert).toEqual([
      { name: 'Physik (B.Sc.)', university: 'A' },
      { name: 'Informatik (B.Sc.)', university: 'B' },
    ])
    expect(plan.retire).toEqual([2])
  })

  test('changes nothing when run a second time', () => {
    const stored = [row(1, 'Informatik (B.Sc.)', 'A'), row(2, 'Old course', null, false), row(3, 'Physik (B.Sc.)', 'A'), row(4, 'Informatik (B.Sc.)', 'B')]
    expect(planImport(catalogue, stored)).toEqual({ insert: [], update: [], retire: [] })
  })

  test('offers a retired course again once it is listed', () => {
    const plan = planImport(catalogue, [row(1, 'Physik (B.Sc.)', 'A', false)])
    expect(plan.update).toEqual([{ id: 1, university: 'A' }])
  })

  test('the shipped catalogue is valid and has no duplicates', () => {
    const parsed = StudyProgrammeCatalogue.parse(augsburg)
    for (const university of parsed.universities) {
      expect(new Set(university.courses).size).toBe(university.courses.length)
    }
  })
})
