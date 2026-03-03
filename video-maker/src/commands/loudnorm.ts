import { execSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import { loadConfig } from '../config/parser';
import { Logger } from '../utils/logger';

const REFERENCE_FILE = path.resolve(__dirname, '../../../me/example.mp4');

function getLoudness(filePath: string): { i: number; tp: number; lra: number } {
  Logger.info(`Analyzing loudness: ${path.basename(filePath)}`);
  const result = execSync(
    `ffmpeg -i "${filePath}" -af loudnorm=print_format=json -f null - 2>&1`,
    { encoding: 'utf-8', maxBuffer: 10 * 1024 * 1024 },
  );

  const jsonMatch = result.match(/\{[\s\S]*"input_i"[\s\S]*\}/);
  if (!jsonMatch) throw new Error(`Failed to analyze loudness of ${filePath}`);

  const data = JSON.parse(jsonMatch[0]);
  return {
    i: parseFloat(data.input_i),
    tp: parseFloat(data.input_tp),
    lra: parseFloat(data.input_lra),
  };
}

async function main() {
  const configPath = process.argv[2];
  if (!configPath) {
    Logger.error('Usage: pnpm run loudnorm <path/to/config.json>');
    process.exit(1);
  }

  if (!fs.existsSync(REFERENCE_FILE)) {
    Logger.error(`Reference file not found: ${REFERENCE_FILE}`);
    process.exit(1);
  }

  const config = await loadConfig(configPath);
  const outputDir = path.join(config.basePath, 'output');
  const inputFile = path.join(outputDir, 'final.mp4');

  if (!fs.existsSync(inputFile)) {
    Logger.error(`Output file not found: ${inputFile}`);
    process.exit(1);
  }

  const LOUDNESS_OFFSET = -3;

  const ref = getLoudness(REFERENCE_FILE);
  Logger.info(`Reference loudness: ${ref.i.toFixed(1)} LUFS (TP: ${ref.tp.toFixed(1)}, LRA: ${ref.lra.toFixed(1)})`);

  const src = getLoudness(inputFile);
  Logger.info(`Source loudness:    ${src.i.toFixed(1)} LUFS (TP: ${src.tp.toFixed(1)}, LRA: ${src.lra.toFixed(1)})`);

  const normalizedFile = path.join(outputDir, 'final-normalized.mp4');

  const targetI = ref.i + LOUDNESS_OFFSET;
  const targetTp = Math.min(ref.tp + LOUDNESS_OFFSET, 0).toFixed(1);

  Logger.info(`Normalizing to ${targetI.toFixed(1)} LUFS (offset ${LOUDNESS_OFFSET} dB from reference)...`);

  execSync(
    `ffmpeg -i "${inputFile}" -af "loudnorm=I=${targetI.toFixed(1)}:TP=${targetTp}:LRA=${ref.lra.toFixed(1)}:measured_I=${src.i}:measured_TP=${src.tp}:measured_LRA=${src.lra}:measured_thresh=${src.i - 10}:linear=true" -c:v copy -y "${normalizedFile}"`,
    { stdio: 'inherit' },
  );

  Logger.success(`Normalized: ${normalizedFile}`);
}

main().catch((err) => {
  Logger.error(err.message);
  process.exit(1);
});
