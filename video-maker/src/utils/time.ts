/**
 * Parses a flexible time value into seconds.
 *
 * Supported formats:
 *   - number:  60        → 60s
 *   - seconds: "34s"     → 34s
 *   - minutes: "1.5m"    → 90s
 *   - mm:ss:   "1:23"    → 83s
 *   - hh:mm:ss: "1:02:30" → 3750s
 *   - plain:   "60"      → 60s
 *   - negative values are preserved (e.g. -1.2, "-1.2", "-5s")
 */
export function parseTime(value: string | number): number {
  if (typeof value === 'number') {
    return value;
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error('Empty time value');
  }

  const negative = trimmed.startsWith('-');
  const abs = negative ? trimmed.slice(1) : trimmed;
  const sign = negative ? -1 : 1;

  // "34s" / "1.5s"
  if (abs.endsWith('s')) {
    const num = parseFloat(abs.slice(0, -1));
    if (isNaN(num)) throw new Error(`Invalid time value: "${value}"`);
    return sign * num;
  }

  // "1.5m" / "2m"
  if (abs.endsWith('m')) {
    const num = parseFloat(abs.slice(0, -1));
    if (isNaN(num)) throw new Error(`Invalid time value: "${value}"`);
    return sign * num * 60;
  }

  // "1:23" (mm:ss) or "1:02:30" (hh:mm:ss)
  if (abs.includes(':')) {
    const parts = abs.split(':').map(Number);
    if (parts.some(isNaN)) throw new Error(`Invalid time value: "${value}"`);

    if (parts.length === 2) {
      return sign * (parts[0]! * 60 + parts[1]!);
    }
    if (parts.length === 3) {
      return sign * (parts[0]! * 3600 + parts[1]! * 60 + parts[2]!);
    }
    throw new Error(`Invalid time value: "${value}"`);
  }

  // Plain number string "60"
  const num = parseFloat(abs);
  if (isNaN(num)) throw new Error(`Invalid time value: "${value}"`);
  return sign * num;
}
