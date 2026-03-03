import fs from 'fs/promises';
import path from 'path';

/**
 * Checks if a file exists and is accessible.
 */
export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensures a directory exists, creates it if it doesn't.
 */
export async function ensureDirectoryExists(dirPath: string): Promise<void> {
  try {
    await fs.mkdir(dirPath, { recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
  }
}

/**
 * Resolves an absolute path given a base directory and a relative file name.
 */
export function resolveMediaFile(basePath: string, filename: string): string {
  if (path.isAbsolute(filename)) {
    return filename;
  }
  return path.resolve(basePath, filename);
}
