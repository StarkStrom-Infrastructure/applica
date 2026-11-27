import { describe, expect, test } from 'bun:test'
import { canvasPixelSize } from '../canvasPixelSize'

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
