import 'dotenv/config';
import { loadConfig } from './config/parser';
import { VideoRenderer } from './core/renderer';
import { initFfmpeg } from './services/ffmpeg.service';
import { Logger } from './utils/logger';
import { SubtitleMode } from './config/schema';
import { registerCleanupHandlers } from './utils/process-tracker';

function parseSubtitleMode(): SubtitleMode {
  if (process.argv.includes('--new')) return 'force';

  const idx = process.argv.indexOf('--subtitles');
  if (idx === -1) return 'auto';

  const value = process.argv[idx + 1];
  if (value === 'off' || value === 'auto' || value === 'force') {
    return value;
  }

  Logger.error('Invalid --subtitles value. Use: off, auto, force');
  process.exit(1);
}

function parseRedetect(): boolean {
  return process.argv.includes('--redetect') || process.argv.includes('--new');
}

function parseScenes(): Set<number> | null {
  const idx = process.argv.indexOf('--scenes');
  if (idx === -1) return null;

  const value = process.argv[idx + 1];
  if (!value) {
    Logger.error('--scenes requires a value. Example: --scenes 1,3,5');
    process.exit(1);
  }

  const indices = new Set<number>();
  for (const part of value.split(',')) {
    const n = parseInt(part.trim(), 10);
    if (isNaN(n) || n < 1) {
      Logger.error(`Invalid scene number: "${part.trim()}". Must be a positive integer.`);
      process.exit(1);
    }
    indices.add(n);
  }

  return indices;
}

async function main() {
  const configPath = process.argv[2];

  if (!configPath) {
    Logger.error('Usage: pnpm start <path/to/config.json> [--subtitles off|auto|force] [--scenes 1,3,5] [--redetect] [--new] [--preview]');
    process.exit(1);
  }

  registerCleanupHandlers();
  initFfmpeg();

  const subtitleMode = parseSubtitleMode();
  const sceneFilter = parseScenes();
  const redetect = parseRedetect();
  const isNew = process.argv.includes('--new');
  const preview = process.argv.includes('--preview');

  try {
    const config = await loadConfig(configPath);
    Logger.info(`Base path: ${config.basePath}`);
    Logger.info(`Scenes: ${config.scenes.length}`);
    Logger.info(`Output: ${config.outputName}`);
    Logger.info(`Resolution: ${config.resolution.width}x${config.resolution.height}`);
    Logger.info(`Subtitles: ${subtitleMode}`);
    if (preview) {
      Logger.info('Mode: --preview (no blur, fast encoding)');
    }
    if (process.argv.includes('--new')) {
      Logger.info('Mode: --new (redetect speech + regenerate subtitles)');
    }
    if (sceneFilter) {
      Logger.info(`Scene filter: ${[...sceneFilter].join(', ')}`);
    }

    const renderer = new VideoRenderer(config, configPath, subtitleMode, sceneFilter, redetect, isNew, preview);
    await renderer.render();
  } catch (error) {
    if (error instanceof Error) {
      Logger.error(error.message);
    }
    process.exit(1);
  }
}

main();
