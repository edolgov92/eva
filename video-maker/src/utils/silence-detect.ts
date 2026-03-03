import { ffmpeg } from '../services/ffmpeg.service';
import { Logger } from './logger';
import { trackFfmpegCommand } from './process-tracker';

export interface SpeechBoundaries {
  /** Timestamp in seconds where speech begins */
  start: number;
  /** Timestamp in seconds where speech ends */
  end: number;
}

interface SilenceDetectOptions {
  /** Noise floor threshold (default: "-30dB") */
  noise?: string;
  /** Minimum silence duration in seconds to count as a pause (default: 0.3) */
  minSilenceDuration?: number;
  /** Padding in seconds to keep before/after detected speech (default: 0.15) */
  padding?: number;
  /** Guaranteed trim from start/end in seconds regardless of detection (default: 1.0) */
  guaranteedTrim?: number;
}

/**
 * Runs FFmpeg's silencedetect filter on a media file and returns
 * the timestamps where speech begins and ends.
 */
export async function detectSpeechBoundaries(
  filePath: string,
  totalDuration: number,
  options: SilenceDetectOptions = {},
): Promise<SpeechBoundaries> {
  const noise = options.noise ?? '-30dB';
  const minDuration = options.minSilenceDuration ?? 0.3;
  const padding = options.padding ?? 0.3;
  const guaranteedTrim = options.guaranteedTrim ?? 1.0;

  Logger.info(`    Auto-detecting speech boundaries (noise=${noise}, minSilence=${minDuration}s, trim=${guaranteedTrim}s)...`);

  const trimmedDuration = totalDuration - guaranteedTrim * 2;
  if (trimmedDuration <= 0) {
    Logger.info(`    File too short for guaranteed trim — using full duration.`);
    return { start: 0, end: totalDuration };
  }

  // Run silencedetect only on the portion after guaranteed trim
  // so button clicks / camera noises don't pollute detection
  const silencePeriods = await runSilenceDetect(filePath, noise, minDuration, guaranteedTrim, trimmedDuration);

  // Timestamps from silencedetect are relative to the seeked position,
  // so offset them back to absolute file time
  let speechStart = guaranteedTrim;
  let speechEnd = totalDuration - guaranteedTrim;

  if (silencePeriods.length > 0) {
    const first = silencePeriods[0]!;
    if (first.start < 0.1 && first.end !== undefined) {
      speechStart = guaranteedTrim + first.end;
    }
  }

  if (silencePeriods.length > 0) {
    const last = silencePeriods[silencePeriods.length - 1]!;
    const absLastEnd = guaranteedTrim + (last.end ?? trimmedDuration);
    if (last.end === undefined || trimmedDuration - (last.end ?? trimmedDuration) < 0.5) {
      speechEnd = guaranteedTrim + last.start;
    }
  }

  speechStart = Math.max(guaranteedTrim, speechStart - padding);
  speechEnd = Math.min(totalDuration - guaranteedTrim, speechEnd + padding);

  if (speechEnd <= speechStart) {
    speechStart = guaranteedTrim;
    speechEnd = totalDuration - guaranteedTrim;
  }

  Logger.info(`    Detected speech: ${speechStart.toFixed(2)}s → ${speechEnd.toFixed(2)}s`);

  return { start: speechStart, end: speechEnd };
}

interface SilencePeriod {
  start: number;
  end?: number;
}

function runSilenceDetect(
  filePath: string,
  noise: string,
  minDuration: number,
  seekStart?: number,
  duration?: number,
): Promise<SilencePeriod[]> {
  return new Promise((resolve, reject) => {
    const periods: SilencePeriod[] = [];
    let stderr = '';

    const cmd = ffmpeg().input(filePath);
    if (seekStart !== undefined) cmd.inputOptions(['-ss', seekStart.toFixed(3)]);
    if (duration !== undefined) cmd.inputOptions(['-t', duration.toFixed(3)]);

    cmd
      .audioFilters(`silencedetect=noise=${noise}:d=${minDuration}`)
      .outputOptions(['-f', 'null'])
      .output('-')
      .on('stderr', (line: string) => {
        stderr += line + '\n';

        const startMatch = line.match(/silence_start:\s*([\d.]+)/);
        if (startMatch) {
          periods.push({ start: parseFloat(startMatch[1]!) });
        }

        const endMatch = line.match(/silence_end:\s*([\d.]+)/);
        if (endMatch && periods.length > 0) {
          const last = periods[periods.length - 1]!;
          if (last.end === undefined) {
            last.end = parseFloat(endMatch[1]!);
          }
        }
      })
      .on('end', () => resolve(periods))
      .on('error', (err) => reject(err));
    trackFfmpegCommand(cmd);
    cmd.run();
  });
}
