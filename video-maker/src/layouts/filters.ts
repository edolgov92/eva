/**
 * Generates an FFmpeg crop filter with configurable anchor position.
 *
 * x and y are percentages (0–100) controlling where the crop window is anchored:
 *   0   = top/left edge
 *   50  = center (default, same as FFmpeg's default crop behavior)
 *   100 = bottom/right edge
 *
 * This lets the user shift the visible area when the source media
 * doesn't fit perfectly (e.g. a face gets cut off at the top).
 */
export function buildCropFilter(w: number, h: number, x: number = 50, y: number = 50): string {
  return `crop=${w}:${h}:(iw-${w})*${x}/100:(ih-${h})*${y}/100`;
}
