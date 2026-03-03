import fs from 'fs/promises';
import path from 'path';
import { ffmpeg } from '../services/ffmpeg.service';
import { MediaPart } from '../config/schema';
import { Logger } from '../utils/logger';
import { getMediaDuration } from '../utils/media';
import { parseTime } from '../utils/time';
import { detectSpeechBoundaries, SpeechBoundaries } from '../utils/silence-detect';
import { trackFfmpegCommand } from '../utils/process-tracker';

const AUTO_KEYWORD = 'auto';

function isAuto(value: string | number | undefined): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === AUTO_KEYWORD;
}

export class MediaPreprocessor {
  constructor(private readonly preview: boolean = false) {}

  /**
   * Extracts specified time segments from a media file and concatenates them
   * into a single output file.
   *
   * Special values:
   *   - Negative `end` → relative to total duration (e.g. -1.2 = totalDuration - 1.2)
   *   - `"auto"` for start/end → uses silence detection to find speech boundaries
   */
  async extractParts(
    inputPath: string,
    parts: MediaPart[],
    tempDir: string,
    prefix: string,
  ): Promise<string> {
    const totalDuration = await getMediaDuration(inputPath);

    // Run silence detection once if any part uses "auto"
    const needsDetection = parts.some((p) => isAuto(p.start) || isAuto(p.end));
    let speech: SpeechBoundaries | null = null;
    if (needsDetection) {
      speech = await detectSpeechBoundaries(inputPath, totalDuration);
    }

    const resolvedParts = parts.map((part) => {
      let start: number;
      if (isAuto(part.start)) {
        start = speech!.start;
      } else {
        start = part.start !== undefined ? parseTime(part.start) : 0;
      }

      let end: number;
      if (isAuto(part.end)) {
        end = speech!.end;
      } else if (part.end !== undefined) {
        const rawEnd = parseTime(part.end);
        end = rawEnd < 0 ? totalDuration + rawEnd : rawEnd;
      } else {
        end = totalDuration;
      }

      return { start, end };
    });

    Logger.info(`  Extracting ${resolvedParts.length} part(s) from ${path.basename(inputPath)} (total: ${totalDuration.toFixed(1)}s)`);

    const segmentPaths: string[] = [];
    for (let i = 0; i < resolvedParts.length; i++) {
      const { start, end } = resolvedParts[i]!;
      const duration = end - start;
      Logger.info(`    Part ${i + 1}: ${start.toFixed(1)}s → ${end.toFixed(1)}s (${duration.toFixed(1)}s)`);
      const segmentPath = path.join(tempDir, `${prefix}_seg${i}.mp4`);
      await this.extractSegment(inputPath, start, duration, segmentPath);
      segmentPaths.push(segmentPath);
    }

    if (segmentPaths.length === 1) {
      return segmentPaths[0]!;
    }

    const outputPath = path.join(tempDir, `${prefix}_joined.mp4`);
    await this.concatenateSegments(segmentPaths, outputPath, tempDir, prefix);
    return outputPath;
  }

  private extractSegment(
    inputPath: string,
    start: number,
    duration: number,
    outputPath: string,
  ): Promise<void> {
    const outputOptions = this.preview
      ? [
        '-t', duration.toFixed(3),
        '-c:v', 'libx264',
        '-preset', 'ultrafast',
        '-crf', '35',
        '-pix_fmt', 'yuv420p',
        '-r', '10',
        '-c:a', 'aac',
        '-b:a', '64k',
        '-threads', '0',
      ]
      : [
        '-t', duration.toFixed(3),
        '-c:v', 'libx264',
        '-preset', 'ultrafast',
        '-crf', '18',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-threads', '0',
      ];

    return new Promise((resolve, reject) => {
      const cmd = ffmpeg()
        .input(inputPath)
        .inputOptions(['-ss', start.toFixed(3)])
        .outputOptions(outputOptions)
        .output(outputPath)
        .on('start', (cmdline) => {
          Logger.info(`    ffmpeg: ${cmdline}`);
        })
        .on('end', () => resolve())
        .on('error', (err) => reject(err));
      trackFfmpegCommand(cmd);
      cmd.run();
    });
  }

  private async concatenateSegments(
    segmentPaths: string[],
    outputPath: string,
    tempDir: string,
    prefix: string,
  ): Promise<void> {
    const listPath = path.join(tempDir, `${prefix}_concat.txt`);
    const listContent = segmentPaths
      .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
      .join('\n');

    await fs.writeFile(listPath, listContent, 'utf-8');

    return new Promise((resolve, reject) => {
      const cmd = ffmpeg()
        .input(listPath)
        .inputOptions(['-f', 'concat', '-safe', '0'])
        .outputOptions(['-c', 'copy'])
        .output(outputPath)
        .on('end', () => resolve())
        .on('error', (err) => reject(err));
      trackFfmpegCommand(cmd);
      cmd.run();
    });
  }
}
