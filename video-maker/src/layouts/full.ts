import { ProjectConfig, CropOffset } from '../config/schema';
import { ensureEven } from '../utils/math';
import { buildCropFilter } from './filters';

export function generateFullPrimaryFilter(
  resolution: ProjectConfig['resolution'],
  crop?: CropOffset,
): string {
  const w = ensureEven(resolution.width);
  const h = ensureEven(resolution.height);
  const cx = crop?.x ?? 50;
  const cy = crop?.y ?? 50;

  return `[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase,${buildCropFilter(w, h, cx, cy)}[outv]`;
}

export function generateFullSecondaryFilter(
  resolution: ProjectConfig['resolution'],
  crop?: CropOffset,
): string {
  const w = ensureEven(resolution.width);
  const h = ensureEven(resolution.height);
  const cx = crop?.x ?? 50;
  const cy = crop?.y ?? 50;

  return `[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase,${buildCropFilter(w, h, cx, cy)}[outv]`;
}
