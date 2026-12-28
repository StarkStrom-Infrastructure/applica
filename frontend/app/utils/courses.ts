// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/** Value of the "other course" entry in the pickers; never sent to the backend */
export const OTHER_COURSE = 0

/** Courses by university, in the order given; courses without one come last */
export function groupCourses<T extends { university: string | null }>(courses: T[]): Array<{ university: string; courses: T[] }> {
  const groups = new Map<string, T[]>()
  for (const course of courses) {
    const university = course.university ?? ''
    const group = groups.get(university)
    if (group) group.push(course)
    else groups.set(university, [course])
  }
  return [...groups]
    .map(([university, members]) => ({ university, courses: members }))
    .sort((a, b) => Number(!a.university) - Number(!b.university) || a.university.localeCompare(b.university, 'de'))
}
