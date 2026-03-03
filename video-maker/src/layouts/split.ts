import { SplitScene, ProjectConfig, CropOffset } from '../config/schema';
import { ensureEven } from '../utils/math';
import { buildCropFilter } from './filters';

export function generateSplitFilter(
  scene: SplitScene,
  resolution: ProjectConfig['resolution'],
  primaryCrop?: CropOffset,
  secondaryCrop?: CropOffset,
): string {
  const w = ensureEven(resolution.width);
  const totalH = resolution.height;

  const primaryH = ensureEven(Math.floor(totalH * (scene.primaryPercentage / 100)));
  const secondaryH = ensureEven(totalH - primaryH);

  const pCropX = primaryCrop?.x ?? 50;
  const pCropY = primaryCrop?.y ?? 50;
  const sCropX = secondaryCrop?.x ?? 50;
  const sCropY = secondaryCrop?.y ?? 50;

  return `[0:v]scale=${w}:${primaryH}:force_original_aspect_ratio=increase,${buildCropFilter(w, primaryH, pCropX, pCropY)}[top];` +
         `[1:v]scale=${w}:${secondaryH}:force_original_aspect_ratio=increase,${buildCropFilter(w, secondaryH, sCropX, sCropY)}[bottom];` +
         `[top][bottom]vstack=inputs=2[outv]`;
}
