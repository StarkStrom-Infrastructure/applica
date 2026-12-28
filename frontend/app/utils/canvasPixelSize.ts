// SPDX-FileCopyrightText: 2025-2026 GoliathLabs <https://github.com/GoliathLabs>
// SPDX-License-Identifier: GPL-3.0-or-later
/** Below the backend's cap for a signature image (3000 x 1500) */
const MAX_PIXEL_WIDTH = 2800
const MAX_PIXEL_HEIGHT = 1400

/**
 * The device pixel ratio to draw with: at least 1, and no more than keeps the
 * image within the size the backend accepts (high density plus browser zoom).
 */
export function canvasRatio(cssWidth: number, cssHeight: number, devicePixelRatio: number): number {
  const ratio = Math.max(devicePixelRatio || 1, 1)
  if (!(cssWidth > 0) || !(cssHeight > 0)) return ratio
  return Math.min(ratio, MAX_PIXEL_WIDTH / cssWidth, MAX_PIXEL_HEIGHT / cssHeight)
}

/**
 * Pixel size of a high-DPI canvas for a CSS width and height, or null while
 * the element has no width (hidden container), when sizing it would leave
 * the signature pad at width 0.
 */
export function canvasPixelSize(
  cssWidth: number,
  cssHeight: number,
  ratio: number
): { width: number; height: number } | null {
  if (!(cssWidth > 0) || !(cssHeight > 0)) return null
  return { width: Math.round(cssWidth * ratio), height: Math.round(cssHeight * ratio) }
}
