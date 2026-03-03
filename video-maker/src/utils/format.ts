/**
 * Formats seconds into a human-readable mm:ss or h:mm:ss string.
 */
export function formatTime(seconds: number): string {
  const negative = seconds < 0;
  const abs = Math.abs(seconds);

  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const s = abs % 60;

  const ss = s.toFixed(1).padStart(4, '0');
  const prefix = negative ? '-' : '';

  if (h > 0) {
    return `${prefix}${h}:${String(m).padStart(2, '0')}:${ss}`;
  }
  return `${prefix}${m}:${ss}`;
}
