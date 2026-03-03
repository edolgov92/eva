import fs from 'fs/promises';
import path from 'path';
import { Logger } from './logger';

/**
 * Attempts to find a scenario.md file in the same directory as the config file.
 * Returns null if not found.
 */
export async function findScenarioFile(configPath: string): Promise<string | null> {
  const dir = path.dirname(path.resolve(configPath));
  const scenarioPath = path.join(dir, 'scenario.md');

  try {
    await fs.access(scenarioPath);
    return scenarioPath;
  } catch {
    return null;
  }
}

/**
 * Parses a scenario.md file and extracts the spoken text for each scene.
 * Returns a map of 0-based scene index → spoken text.
 *
 * Expected format:
 *   ### СЦЕНА 1 — ...
 *   > "Spoken text here"
 */
export async function parseScenario(filePath: string): Promise<Map<number, string>> {
  const content = await fs.readFile(filePath, 'utf-8');
  const lines = content.split('\n');
  const scenes = new Map<number, string>();

  let currentScene = -1;

  for (const line of lines) {
    const sceneMatch = line.match(/^###\s+СЦЕНА\s+(\d+)/i);
    if (sceneMatch) {
      currentScene = parseInt(sceneMatch[1]!, 10) - 1;
      continue;
    }

    if (currentScene >= 0) {
      const quoteMatch = line.match(/^>\s*"(.+)"$/);
      if (quoteMatch) {
        const existing = scenes.get(currentScene);
        const text = quoteMatch[1]!;
        scenes.set(currentScene, existing ? `${existing} ${text}` : text);
      }
    }
  }

  return scenes;
}

/**
 * Loads scenario context from a scenario.md file next to the config.
 * Returns null if no scenario file is found.
 */
export async function loadScenarioContext(configPath: string): Promise<Map<number, string> | null> {
  const scenarioPath = await findScenarioFile(configPath);
  if (!scenarioPath) return null;

  try {
    const map = await parseScenario(scenarioPath);
    if (map.size > 0) {
      Logger.info(`Loaded scenario context: ${map.size} scene(s) from ${path.basename(scenarioPath)}`);
    }
    return map;
  } catch {
    Logger.warn('Failed to parse scenario.md — continuing without context');
    return null;
  }
}
