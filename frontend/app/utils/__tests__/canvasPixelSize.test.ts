// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, test } from 'bun:test'
import { canvasPixelSize, canvasRatio } from '../canvasPixelSize'

describe('canvasPixelSize', () => {
  test('is null while the container is hidden', () => {
    expect(canvasPixelSize(0, 180, 2)).toBeNull()
  })
  test('scales by the device pixel ratio', () => {
    expect(canvasPixelSize(600, 180, 2)).toEqual({ width: 1200, height: 360 })
  })
  test('rounds fractional widths', () => {
    expect(canvasPixelSize(333.5, 180, 1)).toEqual({ width: 334, height: 180 })
  })
})

describe('canvasRatio', () => {
  test('is the device pixel ratio for ordinary screens, at least 1', () => {
    expect(canvasRatio(730, 180, 2)).toBe(2)
    expect(canvasRatio(360, 180, 3.5)).toBe(3.5)
    expect(canvasRatio(730, 180, 0.8)).toBe(1)
  })
  test('keeps the image within the accepted size at high density and zoom', () => {
    for (const [width, ratio] of [[730, 4], [730, 8], [1200, 3], [300, 10]] as const) {
      const size = canvasPixelSize(width, 180, canvasRatio(width, 180, ratio))!
      expect(size.width).toBeLessThanOrEqual(2800)
      expect(size.height).toBeLessThanOrEqual(1400)
    }
  })
})
