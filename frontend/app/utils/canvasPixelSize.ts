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
