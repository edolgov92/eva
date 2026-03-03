import { MediaPart, SubtitleWord } from '../config/schema';
import { parseTime } from './time';

export interface AbsolutePart {
  start: number;
  end: number;
}

/**
 * Resolves MediaPart[] to absolute time ranges in seconds.
 * "auto" values must already be resolved to numbers before calling this.
 */
export function resolvePartsToAbsolute(parts: MediaPart[], totalDuration: number): AbsolutePart[] {
  return parts.map((part) => {
    const start = part.start !== undefined ? parseTime(part.start) : 0;
    let end: number;
    if (part.end !== undefined) {
      const rawEnd = parseTime(part.end);
      end = rawEnd < 0 ? totalDuration + rawEnd : rawEnd;
    } else {
      end = totalDuration;
    }
    return { start, end };
  });
}

/**
 * Maps an absolute timestamp (from original file) to the scene timeline
 * based on extracted parts. Returns null if the timestamp falls outside all parts.
 *
 * Example: parts = [{start:5, end:10}, {start:20, end:30}]
 *   absolute 7.0 → scene 2.0 (7 - 5 = 2, in first segment)
 *   absolute 15.0 → null (between segments)
 *   absolute 23.0 → scene 8.0 (5 + (23 - 20) = 8)
 */
export function mapAbsoluteToSceneTime(absoluteTime: number, parts: AbsolutePart[]): number | null {
  let sceneOffset = 0;
  for (const part of parts) {
    if (absoluteTime >= part.start && absoluteTime <= part.end) {
      return sceneOffset + (absoluteTime - part.start);
    }
    sceneOffset += part.end - part.start;
  }
  return null;
}

/**
 * Converts subtitle word timestamps from absolute (original file) time
 * to scene-relative time based on extracted parts.
 * Words partially outside the parts are clamped to scene boundaries.
 * Words fully outside all parts are filtered out.
 */
export function adjustWordsToSceneTime(
  words: SubtitleWord[],
  parts: AbsolutePart[],
): SubtitleWord[] {
  if (parts.length === 0) return [];

  const totalSceneDuration = parts.reduce((sum, p) => sum + (p.end - p.start), 0);
  const adjusted: SubtitleWord[] = [];

  for (const word of words) {
    const globalStart = parts[0]!.start;
    const globalEnd = parts[parts.length - 1]!.end;

    if (word.end <= globalStart || word.start >= globalEnd) continue;

    let newStart = mapAbsoluteToSceneTime(word.start, parts);
    let newEnd = mapAbsoluteToSceneTime(word.end, parts);

    if (newStart === null) newStart = word.start < globalStart ? 0 : totalSceneDuration;
    if (newEnd === null) newEnd = word.end > globalEnd ? totalSceneDuration : 0;

    if (newStart >= newEnd) continue;

    adjusted.push({
      ...word,
      start: parseFloat(newStart.toFixed(2)),
      end: parseFloat(newEnd.toFixed(2)),
    });
  }
  return adjusted;
}
