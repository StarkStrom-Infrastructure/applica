// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { groupCourses } from '../courses'
import { memberFormFields } from '../memberValidation'

describe('course picker', () => {
  test('groups by university and puts courses without one last', () => {
    const groups = groupCourses([
      { id: 1, university: null },
      { id: 2, university: 'Universität Augsburg' },
      { id: 3, university: 'Technische Hochschule Augsburg' },
      { id: 4, university: 'Universität Augsburg' },
    ])
    expect(groups.map((g) => [g.university, g.courses.map((c) => c.id)])).toEqual([
      ['Technische Hochschule Augsburg', [3]],
      ['Universität Augsburg', [2, 4]],
      ['', [1]],
    ])
  })

  test('the free text belongs to the create dialog only', () => {
    expect(memberFormFields('create')).toContain('courseOther')
    expect(memberFormFields('edit')).not.toContain('courseOther')
  })
})
