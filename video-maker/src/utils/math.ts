/**
 * Computes pixel dimension based on a given percentage.
 * @param percentage The percentage (e.g., 40 for 40%)
 * @param total The total available dimension (e.g., 1920)
 * @returns Evaluated dimension in pixels, floored.
 */
export function calculatePercentage(percentage: number, total: number): number {
  return Math.floor((percentage / 100) * total);
}

/**
 * Parses a string or number value that represents dimension.
 * Examples: '40%', 300, '300px'
 * 
 * @param value The value to parse
 * @param total The total dimension (width or height) to calculate percentage against
 * @returns Evaluated dimension in pixels, floored.
 */
export function parseDimension(value: string | number, total: number): number {
  if (typeof value === 'number') {
    return Math.floor(value);
  }
  
  if (value.endsWith('%')) {
    const percentage = parseFloat(value);
    if (!isNaN(percentage)) {
      return calculatePercentage(percentage, total);
    }
  }

  const parsedInt = parseInt(value, 10);
  return isNaN(parsedInt) ? 0 : parsedInt;
}

/**
 * Ensures an FFmpeg dimension is even, which is required by many encoders (e.g. libx264).
 */
export function ensureEven(value: number): number {
  return value % 2 === 0 ? value : value - 1;
}
