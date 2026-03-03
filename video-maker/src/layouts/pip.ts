import { PiPScene, ProjectConfig, CropOffset } from '../config/schema';
import { parseDimension, ensureEven } from '../utils/math';
import { buildCropFilter } from './filters';

export function generatePiPFilter(
  scene: PiPScene,
  resolution: ProjectConfig['resolution'],
  primaryCrop?: CropOffset,
): string {
  const totalW = ensureEven(resolution.width);
  const totalH = ensureEven(resolution.height);

  const pipW = ensureEven(parseDimension(scene.pipConfig.width, totalW));

  let xOffset = '(W-w)/2';
  let yOffset = '0';

  if (scene.pipConfig.left !== undefined) {
    xOffset = parseDimension(scene.pipConfig.left, totalW).toString();
  } else if (scene.pipConfig.right !== undefined) {
    const right = parseDimension(scene.pipConfig.right, totalW);
    xOffset = `W-w-${right}`;
  }

  if (scene.pipConfig.bottom !== undefined) {
    const bottom = parseDimension(scene.pipConfig.bottom, totalH);
    yOffset = `H-h-${bottom}`;
  }

  const cx = primaryCrop?.x ?? 50;
  const cy = primaryCrop?.y ?? 50;

  const bgScale = `[0:v]scale=${totalW}:${totalH}:force_original_aspect_ratio=increase,${buildCropFilter(totalW, totalH, cx, cy)}[bg]`;

  const border = scene.pipConfig.border;
  let overlayScale: string;

  if (border) {
    const bw = border.width;
    const color = border.color;
    overlayScale = `[1:v]scale=${pipW}:-2,setsar=1,pad=iw+${bw * 2}:ih+${bw * 2}:${bw}:${bw}:color=${color}[fg]`;
  } else {
    overlayScale = `[1:v]scale=${pipW}:-2,setsar=1[fg]`;
  }

  const overlay = `[bg][fg]overlay=x=${xOffset}:y=${yOffset}[outv]`;

  return `${bgScale};${overlayScale};${overlay}`;
}
