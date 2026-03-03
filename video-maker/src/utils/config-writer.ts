import fs from 'fs/promises';
import path from 'path';
import { SubtitleWord, normalizeMediaConfig } from '../config/schema';
import { Logger } from './logger';
import { resolveMediaFile } from './file';
import { getMediaDuration } from './media';
import { parseTime } from './time';
import { detectSpeechBoundaries, SpeechBoundaries } from './silence-detect';

/**
 * Writes generated subtitle words into the config JSON file.
 * Preserves existing per-word styles when merging by index:
 * - If old word[i] had a `style`, it's carried over to new word[i].
 * - Extra old words are dropped; extra new words get no style.
 * Preset, position, width, and default style are never overwritten.
 */
export async function writeSubtitlesToConfig(
  configPath: string,
  sceneSubtitles: Map<number, SubtitleWord[]>,
): Promise<void> {
  const absolutePath = path.resolve(configPath);
  const rawJson = JSON.parse(await fs.readFile(absolutePath, 'utf-8'));

  for (const [sceneIndex, newWords] of sceneSubtitles) {
    const rawScene = rawJson.scenes[sceneIndex];
    if (!rawScene) continue;

    const existing = rawScene.subtitles;
    const existingWords: any[] = existing?.words ?? [];

    const mergedWords = newWords.map((w, i) => {
      const entry: Record<string, unknown> = {
        word: w.word,
        start: w.start,
        end: w.end,
      };

      if (w.line !== undefined) entry.line = w.line;
      if (w.screen !== undefined) entry.screen = w.screen;
      if (w.align !== undefined) entry.align = w.align;

      if (w.style) {
        entry.style = w.style;
      } else if (existingWords[i]?.style) {
        entry.style = existingWords[i].style;
      }

      return entry;
    });

    if (existing) {
      existing.words = mergedWords;
    } else {
      rawScene.subtitles = {
        preset: 'basic',
        words: mergedWords,
      };
    }
  }

  await fs.writeFile(absolutePath, JSON.stringify(rawJson, null, 2) + '\n', 'utf-8');
  Logger.success(`Saved subtitles to ${absolutePath}`);
}

function isAuto(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === 'auto';
}

async function getSpeechCached(
  filePath: string,
  cache: Map<string, SpeechBoundaries>,
): Promise<SpeechBoundaries> {
  const cached = cache.get(filePath);
  if (cached) return cached;
  const duration = await getMediaDuration(filePath);
  const speech = await detectSpeechBoundaries(filePath, duration);
  cache.set(filePath, speech);
  return speech;
}

function stringPartsContainsAuto(parts: string): boolean {
  return parts.toLowerCase().includes('auto');
}

function resolveStringParts(parts: string, speech: SpeechBoundaries): string {
  return parts.split(';').map((segment) => {
    const s = segment.trim();
    const colonIdx = s.indexOf(':');
    const timePart = colonIdx >= 0 ? s.substring(0, colonIdx) : s;
    const paramsPart = colonIdx >= 0 ? s.substring(colonIdx) : '';

    const dashIdx = timePart.indexOf('-', timePart.toLowerCase().startsWith('auto') ? 4 : (timePart.startsWith('-') ? 1 : 0));
    if (dashIdx === -1) return s;

    let start = timePart.substring(0, dashIdx);
    let end = timePart.substring(dashIdx + 1);

    if (start.toLowerCase() === 'auto') start = speech.start.toFixed(2);
    if (end.toLowerCase() === 'auto') end = speech.end.toFixed(2);

    return `${start}-${end}${paramsPart}`;
  }).join('; ');
}

async function resolveAutoInMediaConfig(
  mediaConfig: any,
  basePath: string,
  cache: Map<string, SpeechBoundaries>,
): Promise<boolean> {
  if (!mediaConfig || typeof mediaConfig === 'string') return false;
  if (mediaConfig.parts === undefined) return false;

  const filePath = resolveMediaFile(basePath, mediaConfig.file);

  if (typeof mediaConfig.parts === 'string') {
    if (!stringPartsContainsAuto(mediaConfig.parts)) return false;
    const speech = await getSpeechCached(filePath, cache);
    mediaConfig.parts = resolveStringParts(mediaConfig.parts, speech);
    return true;
  }

  if (!Array.isArray(mediaConfig.parts)) return false;

  let changed = false;
  for (const part of mediaConfig.parts) {
    if (isAuto(part.start) || isAuto(part.end)) {
      const speech = await getSpeechCached(filePath, cache);
      if (isAuto(part.start)) {
        part.start = parseFloat(speech.start.toFixed(2));
        changed = true;
      }
      if (isAuto(part.end)) {
        part.end = parseFloat(speech.end.toFixed(2));
        changed = true;
      }
    }
  }

  return changed;
}

/**
 * Resolves all "auto" values in parts across all scenes and persists them to the config file.
 */
export async function resolveAutoPartsInConfig(
  configPath: string,
  basePath: string,
  sceneCount: number,
  sceneFilter?: Set<number> | null,
): Promise<void> {
  const absolutePath = path.resolve(configPath);
  const rawJson = JSON.parse(await fs.readFile(absolutePath, 'utf-8'));
  const cache = new Map<string, SpeechBoundaries>();
  let totalReplacements = 0;

  for (let i = 0; i < sceneCount; i++) {
    if (sceneFilter && !sceneFilter.has(i + 1)) continue;
    const rawScene = rawJson.scenes[i];
    if (!rawScene) continue;

    if (rawScene.primary) {
      if (await resolveAutoInMediaConfig(rawScene.primary, basePath, cache)) totalReplacements++;
    }
    if (Array.isArray(rawScene.audios)) {
      for (const audioEntry of rawScene.audios) {
        if (await resolveAutoInMediaConfig(audioEntry, basePath, cache)) totalReplacements++;
      }
    }
  }

  if (totalReplacements > 0) {
    await fs.writeFile(absolutePath, JSON.stringify(rawJson, null, 2) + '\n', 'utf-8');
    Logger.info(`Resolved "auto" in ${totalReplacements} media config(s) → saved to config.`);
  }
}

function resetStringPartsToAuto(parts: string): string {
  return parts.split(';').map((segment) => {
    const s = segment.trim();
    const colonIdx = s.indexOf(':');
    const paramsPart = colonIdx >= 0 ? s.substring(colonIdx) : '';
    return `auto-auto${paramsPart}`;
  }).join('; ');
}

function resetMediaConfigParts(mediaConfig: any): boolean {
  if (!mediaConfig || typeof mediaConfig === 'string') return false;
  if (mediaConfig.parts === undefined) return false;

  if (typeof mediaConfig.parts === 'string') {
    const reset = resetStringPartsToAuto(mediaConfig.parts);
    if (reset !== mediaConfig.parts) {
      mediaConfig.parts = reset;
      return true;
    }
    return false;
  }

  if (!Array.isArray(mediaConfig.parts)) return false;

  let changed = false;
  for (const part of mediaConfig.parts) {
    if (part.start !== undefined && part.start !== 'auto') {
      part.start = 'auto';
      changed = true;
    }
    if (part.end !== undefined && part.end !== 'auto') {
      part.end = 'auto';
      changed = true;
    }
  }
  return changed;
}

/**
 * Resets all start/end values in primary and audio parts to "auto" so they get re-detected.
 */
export async function resetPartsToAuto(
  configPath: string,
  sceneCount: number,
  sceneFilter?: Set<number> | null,
): Promise<void> {
  const absolutePath = path.resolve(configPath);
  const rawJson = JSON.parse(await fs.readFile(absolutePath, 'utf-8'));
  let changed = false;

  for (let i = 0; i < sceneCount; i++) {
    if (sceneFilter && !sceneFilter.has(i + 1)) continue;
    const rawScene = rawJson.scenes[i];
    if (!rawScene) continue;

    if (rawScene.primary) {
      if (resetMediaConfigParts(rawScene.primary)) changed = true;
    }
    if (Array.isArray(rawScene.audios)) {
      for (const audioEntry of rawScene.audios) {
        if (resetMediaConfigParts(audioEntry)) changed = true;
      }
    }
  }

  if (changed) {
    await fs.writeFile(absolutePath, JSON.stringify(rawJson, null, 2) + '\n', 'utf-8');
  }
}

/**
 * Resets all secondary parts to "auto-auto" so they get re-allocated sequentially.
 */
export async function resetSecondaryPartsToAuto(
  configPath: string,
  sceneCount: number,
  sceneFilter?: Set<number> | null,
): Promise<void> {
  const absolutePath = path.resolve(configPath);
  const rawJson = JSON.parse(await fs.readFile(absolutePath, 'utf-8'));
  let changed = false;

  for (let i = 0; i < sceneCount; i++) {
    if (sceneFilter && !sceneFilter.has(i + 1)) continue;
    const rawScene = rawJson.scenes[i];
    if (!rawScene?.secondary || typeof rawScene.secondary === 'string') continue;
    if (resetMediaConfigParts(rawScene.secondary)) changed = true;
  }

  if (changed) {
    await fs.writeFile(absolutePath, JSON.stringify(rawJson, null, 2) + '\n', 'utf-8');
  }
}

// --- Secondary auto-allocation helpers ---

function hasAutoInParts(parts: unknown): boolean {
  if (!parts) return false;
  if (typeof parts === 'string') return parts.toLowerCase().includes('auto');
  if (Array.isArray(parts)) {
    return parts.some((p: any) => isAuto(p.start) || isAuto(p.end));
  }
  return false;
}

function findDashSeparator(timePart: string): number {
  const startIdx = timePart.startsWith('-') ? 1 : 0;
  return timePart.indexOf('-', startIdx);
}

function formatNum(n: number): string {
  return String(parseFloat(n.toFixed(2)));
}

function computePartsTotalDuration(parts: unknown, totalDuration: number): number {
  if (typeof parts === 'string') {
    let total = 0;
    for (const seg of parts.split(';')) {
      const s = seg.trim();
      if (!s) continue;

      const colonIdx = s.indexOf(':');
      const timePart = colonIdx >= 0 ? s.substring(0, colonIdx) : s;

      const dashIdx = findDashSeparator(timePart);
      if (dashIdx === -1) continue;

      const startStr = timePart.substring(0, dashIdx).trim();
      const endStr = timePart.substring(dashIdx + 1).trim();

      if (startStr.toLowerCase() === 'auto' || endStr.toLowerCase() === 'auto') continue;

      const start = parseTime(startStr || '0');
      const rawEnd = parseTime(endStr || String(totalDuration));
      const end = rawEnd < 0 ? totalDuration + rawEnd : rawEnd;
      total += Math.max(0, end - start);
    }
    return total > 0 ? total : totalDuration;
  }

  if (Array.isArray(parts)) {
    let total = 0;
    for (const part of parts) {
      if (isAuto(part.start) || isAuto(part.end)) continue;
      const start = part.start !== undefined ? parseTime(part.start) : 0;
      const rawEnd = part.end !== undefined ? parseTime(part.end) : totalDuration;
      const end = rawEnd < 0 ? totalDuration + rawEnd : rawEnd;
      total += Math.max(0, end - start);
    }
    return total > 0 ? total : totalDuration;
  }

  return totalDuration;
}

async function getMediaEffectiveDuration(config: any, basePath: string): Promise<number | null> {
  if (typeof config === 'string') {
    try {
      return await getMediaDuration(resolveMediaFile(basePath, config));
    } catch {
      return null;
    }
  }

  if (!config?.file) return null;

  try {
    const filePath = resolveMediaFile(basePath, config.file);
    const totalDuration = await getMediaDuration(filePath);
    if (!config.parts) return totalDuration;
    return computePartsTotalDuration(config.parts, totalDuration);
  } catch {
    return null;
  }
}

async function computeSceneDuration(rawScene: any, basePath: string): Promise<number | null> {
  if (rawScene.duration) return rawScene.duration;

  if (rawScene.primary) {
    const dur = await getMediaEffectiveDuration(rawScene.primary, basePath);
    if (dur !== null && dur > 0) return dur;
  }

  if (Array.isArray(rawScene.audios) && rawScene.audios.length > 0) {
    const dur = await getMediaEffectiveDuration(rawScene.audios[0], basePath);
    if (dur !== null && dur > 0) return dur;
  }

  return null;
}

function getMaxEndFromParts(parts: unknown, totalDuration: number): number {
  if (typeof parts === 'string') {
    let maxEnd = 0;
    for (const seg of parts.split(';')) {
      const s = seg.trim();
      if (!s) continue;
      const colonIdx = s.indexOf(':');
      const timePart = colonIdx >= 0 ? s.substring(0, colonIdx) : s;
      const dashIdx = findDashSeparator(timePart);
      if (dashIdx === -1) continue;
      const endStr = timePart.substring(dashIdx + 1).trim();
      if (endStr.toLowerCase() === 'auto') continue;
      const rawEnd = parseTime(endStr);
      const end = rawEnd < 0 ? totalDuration + rawEnd : rawEnd;
      if (end > maxEnd) maxEnd = end;
    }
    return maxEnd;
  }

  if (Array.isArray(parts)) {
    let maxEnd = 0;
    for (const part of parts) {
      if (isAuto(part.end)) continue;
      const rawEnd = part.end !== undefined ? parseTime(part.end) : totalDuration;
      const end = rawEnd < 0 ? totalDuration + rawEnd : rawEnd;
      if (end > maxEnd) maxEnd = end;
    }
    return maxEnd;
  }

  return 0;
}

/**
 * Resolves "auto-auto" in secondary parts by sequentially allocating chunks
 * from the B-roll file. Each scene gets the next consecutive segment whose
 * duration matches the scene's primary/audio duration.
 *
 * Always processes ALL scenes (ignores scene filter) to compute correct offsets.
 */
export async function resolveSecondaryAutoPartsInConfig(
  configPath: string,
  basePath: string,
  sceneCount: number,
): Promise<void> {
  const absolutePath = path.resolve(configPath);
  const rawJson = JSON.parse(await fs.readFile(absolutePath, 'utf-8'));

  const offsets = new Map<string, number>();
  let totalReplacements = 0;

  // Process scenes sequentially so each "auto" scene gets the next
  // consecutive chunk, and already-resolved scenes advance the offset
  // past their used range (correct for partial re-runs like --scenes 3).
  for (let i = 0; i < sceneCount; i++) {
    const rawScene = rawJson.scenes[i];
    if (!rawScene?.secondary || typeof rawScene.secondary === 'string') continue;

    const secConfig = rawScene.secondary;

    // Already resolved — advance offset past this scene's range
    if (!hasAutoInParts(secConfig.parts)) {
      const file: string = secConfig.file;
      try {
        const filePath = resolveMediaFile(basePath, file);
        const totalDur = await getMediaDuration(filePath);
        const maxEnd = getMaxEndFromParts(secConfig.parts, totalDur);
        const current = offsets.get(file) ?? 0;
        if (maxEnd > current) offsets.set(file, maxEnd);
      } catch { /* ignore */ }
      continue;
    }

    const sceneDuration = await computeSceneDuration(rawScene, basePath);
    if (sceneDuration === null || sceneDuration <= 0) {
      Logger.warn(`  Scene ${i + 1}: cannot determine duration for secondary auto — skipping`);
      continue;
    }

    const file: string = secConfig.file;
    const offset = offsets.get(file) ?? 0;
    const start = offset;
    const end = offset + sceneDuration;

    if (typeof secConfig.parts === 'string') {
      secConfig.parts = `${formatNum(start)}-${formatNum(end)}`;
    } else {
      secConfig.parts = [
        { start: parseFloat(start.toFixed(2)), end: parseFloat(end.toFixed(2)) },
      ];
    }

    offsets.set(file, end);
    totalReplacements++;
    Logger.info(`  Scene ${i + 1} secondary [${file}]: ${formatNum(start)}s → ${formatNum(end)}s`);
  }

  if (totalReplacements > 0) {
    for (const [file, totalUsed] of offsets) {
      try {
        const filePath = resolveMediaFile(basePath, file);
        const fileDuration = await getMediaDuration(filePath);
        if (totalUsed > fileDuration) {
          Logger.warn(
            `  B-roll "${file}" is ${fileDuration.toFixed(1)}s but ${totalUsed.toFixed(1)}s was allocated — last scenes may have issues.`,
          );
        }
      } catch { /* ignore */ }
    }

    await fs.writeFile(absolutePath, JSON.stringify(rawJson, null, 2) + '\n', 'utf-8');
    Logger.info(`Resolved secondary "auto" in ${totalReplacements} scene(s).`);
  }
}
