import fs from 'fs/promises';
import path from 'path';
import { ProjectConfigSchema, ProjectConfig } from './schema';

/**
 * Loads a JSON configuration file, validates it against the schema,
 * and resolves basePath relative to the config file's directory.
 */
export async function loadConfig(configPath: string): Promise<ProjectConfig> {
  const absoluteConfigPath = path.resolve(configPath);
  const configDir = path.dirname(absoluteConfigPath);

  let fileContent: string;
  try {
    fileContent = await fs.readFile(absoluteConfigPath, 'utf-8');
  } catch {
    throw new Error(`Config file not found: ${absoluteConfigPath}`);
  }

  let jsonParsed: unknown;
  try {
    jsonParsed = JSON.parse(fileContent);
  } catch {
    throw new Error(`Invalid JSON in config file: ${absoluteConfigPath}`);
  }

  const result = ProjectConfigSchema.safeParse(jsonParsed);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Config validation failed:\n${issues}`);
  }

  const config = result.data;

  // Resolve basePath relative to config file location
  config.basePath = path.resolve(configDir, config.basePath);

  return config;
}
