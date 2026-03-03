import { loadConfig } from '../config/parser';
import { Logger } from '../utils/logger';
import { renameSourceFiles } from '../utils/file-renamer';

async function main() {
  const configPath = process.argv[2];

  if (!configPath) {
    Logger.error('Usage: pnpm run rename <path/to/config.json>');
    process.exit(1);
  }

  try {
    const config = await loadConfig(configPath);
    await renameSourceFiles(config.basePath);
  } catch (error) {
    if (error instanceof Error) {
      Logger.error(error.message);
    }
    process.exit(1);
  }
}

main();
