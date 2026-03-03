import ffmpeg from 'fluent-ffmpeg';
import { Logger } from '../utils/logger';

export type FfmpegCommand = ReturnType<typeof ffmpeg>;

export function initFfmpeg(): void {
  ffmpeg.getAvailableFormats((err) => {
    if (err) {
      Logger.error(
        'FFmpeg not found on your system. Install it via: brew install ffmpeg (macOS) or apt install ffmpeg (Linux)',
      );
      process.exit(1);
    }
  });
}

export { ffmpeg };
