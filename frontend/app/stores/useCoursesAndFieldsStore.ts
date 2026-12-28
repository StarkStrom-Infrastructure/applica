// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import type { Course, Field } from '~/types/courseField'

// Courses of study and fields of interest offered in the member form
export const useCoursesAndFieldsStore = defineStore('coursesAndFields', () => {
  const $fields = ref<Field[]>([])
  const $courses = ref<Course[]>([])

  async function fetchFieldsAndCourses(): Promise<void> {
    const data = await Promise.all([
      useNuxtApp().$api<Course[]>('/courses'),
      useNuxtApp().$api<Field[]>('/fields'),
    ])

    $courses.value = data[0]
    $fields.value = data[1]
  }

  return {
    fields: $fields,
    courses: $courses,
    fetchFieldsAndCourses,
  }
})
