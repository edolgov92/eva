import { loadConfig } from '../config/parser';
import { normalizeMediaConfig } from '../config/schema';
import { initFfmpeg } from '../services/ffmpeg.service';
import { Logger } from '../utils/logger';
import { resolveMediaFile } from '../utils/file';
import { getMediaDuration } from '../utils/media';
import { detectSpeechBoundaries, SpeechBoundaries } from '../utils/silence-detect';
import { formatTime } from '../utils/format';
import { resolveAutoPartsInConfig } from '../utils/config-writer';

async function main() {
  const configPath = process.argv[2];

  if (!configPath) {
    Logger.error('Usage: pnpm run detect <path/to/config.json>');
    process.exit(1);
  }

  initFfmpeg();

  try {
    const config = await loadConfig(configPath);

    const cache = new Map<string, SpeechBoundaries>();

    console.log('');
    console.log('┌─────────────────────────────────────────────────┐');
    console.log('│            Speech Detection Report              │');
    console.log('└─────────────────────────────────────────────────┘');
    console.log('');

    for (let i = 0; i < config.scenes.length; i++) {
      const scene = config.scenes[i]!;

      const files: { label: string; file: string }[] = [];

      if ('primary' in scene) {
        const cfg = normalizeMediaConfig(scene.primary);
        files.push({ label: 'primary', file: cfg.file });
      }
      if (scene.audios) {
        for (const audio of scene.audios) {
          const cfg = normalizeMediaConfig(audio);
          files.push({ label: 'audio', file: cfg.file });
        }
      }

      const reported = new Set<string>();
      if (files.length > 0) {
        console.log(`  Scene ${i + 1}  [${scene.layout}]`);
        console.log('  ' + '─'.repeat(45));

        for (const { label, file } of files) {
          const filePath = resolveMediaFile(config.basePath, file);
          if (reported.has(filePath)) {
            console.log(`    ${label}: ${file}  (same file)`);
            continue;
          }
          reported.add(filePath);

          const cached = cache.get(filePath);
          const duration = await getMediaDuration(filePath);
          const speech = cached ?? await detectSpeechBoundaries(filePath, duration);
          if (!cached) cache.set(filePath, speech);
          const speechDur = speech.end - speech.start;

          console.log(`    ${label}: ${file}`);
          console.log(`      Total:    ${formatTime(duration)}`);
          console.log(`      Speech:   ${formatTime(speech.start)}  →  ${formatTime(speech.end)}  (${formatTime(speechDur)})`);
          console.log(`      Silence:  ${formatTime(speech.start)} intro  /  ${formatTime(duration - speech.end)} outro`);
        }
        console.log('');
      }
    }

    await resolveAutoPartsInConfig(configPath, config.basePath, config.scenes.length);
  } catch (error) {
    if (error instanceof Error) {
      Logger.error(error.message);
    }
    process.exit(1);
  }
}

main();
