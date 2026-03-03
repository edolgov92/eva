import fs from 'fs/promises';
import path from 'path';
import { Logger } from './logger';

const VIDEO_EXTENSIONS = new Set(['.mov', '.mp4', '.avi', '.mkv', '.webm']);
const NAMED_PATTERN = /^[ab]\d+\./i;
const CAMERA_PATTERN = /^(IMG|VID|DSC|MOV|MVI|DSCF|P\d|GOPR|GH|DJI|MFN)[\s_-]/i;

/**
 * Renames unprocessed video files in a directory to a1.ext, a2.ext, ...
 * Only renames files that don't already follow the a{N}/b{N} naming convention.
 * Skips if a1.* already exists (files were already renamed).
 * Returns true if any files were renamed.
 */
export async function renameSourceFiles(basePath: string): Promise<boolean> {
  const resolvedPath = path.resolve(basePath);
  const entries = await fs.readdir(resolvedPath);

  const hasNamedFiles = entries.some((f) => NAMED_PATTERN.test(f));
  if (hasNamedFiles) {
    Logger.info('Source files already named (a1/b1 found) — skipping rename.');
    return false;
  }

  const videoFiles = entries
    .filter((f) => {
      const ext = path.extname(f).toLowerCase();
      return VIDEO_EXTENSIONS.has(ext) && CAMERA_PATTERN.test(f);
    })
    .sort();

  if (videoFiles.length === 0) {
    Logger.warn(`No video files found in ${resolvedPath}`);
    return false;
  }

  Logger.info(`Renaming ${videoFiles.length} file(s) in ${resolvedPath}...`);

  for (let i = 0; i < videoFiles.length; i++) {
    const oldName = videoFiles[i]!;
    const ext = path.extname(oldName);
    const newName = `a${i + 1}${ext}`;
    const oldPath = path.join(resolvedPath, oldName);
    const newPath = path.join(resolvedPath, newName);

    await fs.rename(oldPath, newPath);
    Logger.info(`  ${oldName} → ${newName}`);
  }

  Logger.success(`Renamed ${videoFiles.length} file(s).`);
  return true;
}
