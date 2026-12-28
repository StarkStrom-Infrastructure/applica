// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
export type Course = {
  id: number
  name: string
  university: string | null
  active: boolean
  created: string
  updatedAt: string
}

export type Field = {
  id: number
  name: string
  created: string
  updatedAt: string
}
