import { Scene, ProjectConfig, CropOffset } from '../config/schema';
import { generateFullPrimaryFilter, generateFullSecondaryFilter } from './full';
import { generateSplitFilter } from './split';
import { generatePiPFilter } from './pip';

export interface LayoutFilterOptions {
  scene: Scene;
  resolution: ProjectConfig['resolution'];
  primaryCrop?: CropOffset;
  secondaryCrop?: CropOffset;
}

export function generateComplexFilter(options: LayoutFilterOptions): string {
  switch (options.scene.layout) {
    case 'full-primary':
      return generateFullPrimaryFilter(options.resolution, options.primaryCrop);
    case 'full-secondary':
      return generateFullSecondaryFilter(options.resolution, options.secondaryCrop);
    case 'split':
      return generateSplitFilter(options.scene, options.resolution, options.primaryCrop, options.secondaryCrop);
    case 'picture-in-picture':
      return generatePiPFilter(options.scene, options.resolution, options.primaryCrop);
    default:
      throw new Error('Unsupported layout type.');
  }
}
