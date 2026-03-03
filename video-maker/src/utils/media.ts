import ffmpegLib from 'fluent-ffmpeg';

const VIDEO_EXTENSIONS = /\.(mov|mp4|avi|mkv|webm)$/i;
const IMAGE_EXTENSIONS = /\.(jpg|jpeg|png|webp|avif|bmp|tiff)$/i;

export function isVideoFile(filePath: string): boolean {
  return VIDEO_EXTENSIONS.test(filePath);
}

export function isImageFile(filePath: string): boolean {
  return IMAGE_EXTENSIONS.test(filePath);
}

/**
 * Uses ffprobe to extract the duration of a media file in seconds.
 */
export function getMediaDuration(filePath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    ffmpegLib.ffprobe(filePath, (err, metadata) => {
      if (err) {
        reject(new Error(`Failed to probe "${filePath}": ${err.message}`));
        return;
      }
      const duration = metadata.format.duration;
      if (duration === undefined || duration === null) {
        reject(new Error(`Could not determine duration of "${filePath}"`));
        return;
      }
      resolve(duration);
    });
  });
}
