import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { ffmpeg } from '../services/ffmpeg.service';
import { ProjectConfig, SubtitleMode, SubtitleWord } from '../config/schema';
import { loadConfig } from '../config/parser';
import { ensureDirectoryExists } from '../utils/file';
import { Logger } from '../utils/logger';
import { trackFfmpegCommand } from '../utils/process-tracker';
import {
  writeSubtitlesToConfig,
  resolveAutoPartsInConfig,
  resetPartsToAuto,
  resetSecondaryPartsToAuto,
  resolveSecondaryAutoPartsInConfig,
} from '../utils/config-writer';
import { renameSourceFiles } from '../utils/file-renamer';
import { SceneProcessor } from './scene-processor';
import { loadScenarioContext } from '../utils/scenario-parser';

export class VideoRenderer {
  constructor(
    private readonly config: ProjectConfig,
    private readonly configPath: string,
    private readonly subtitleMode: SubtitleMode,
    private readonly sceneFilter: Set<number> | null = null,
    private readonly redetect: boolean = false,
    private readonly isNew: boolean = false,
    private readonly preview: boolean = false,
  ) {}

  async render(): Promise<string> {
    const tempDir = path.join(os.tmpdir(), `video-maker-${crypto.randomUUID()}`);
    await ensureDirectoryExists(tempDir);
    Logger.info(`Temp directory: ${tempDir}`);

    if (this.redetect) {
      await renameSourceFiles(this.config.basePath);
      await resetPartsToAuto(this.configPath, this.config.scenes.length, this.sceneFilter);
      Logger.info('Reset primary/audio parts to "auto" (--redetect).');
      if (this.isNew) {
        await resetSecondaryPartsToAuto(this.configPath, this.config.scenes.length, this.sceneFilter);
        Logger.info('Reset secondary parts to "auto" (--new).');
      }
    }
    await resolveAutoPartsInConfig(this.configPath, this.config.basePath, this.config.scenes.length, this.sceneFilter);
    await resolveSecondaryAutoPartsInConfig(this.configPath, this.config.basePath, this.config.scenes.length);

    const config = await loadConfig(this.configPath);
    const scenarioMap = await loadScenarioContext(this.configPath);
    const processor = new SceneProcessor(config, this.subtitleMode, this.preview, scenarioMap);
    const renderedScenes: string[] = [];
    const generatedSubtitlesMap = new Map<number, SubtitleWord[]>();
    try {
      for (let i = 0; i < config.scenes.length; i++) {
        if (this.sceneFilter && !this.sceneFilter.has(i + 1)) {
          Logger.info(`Skipping scene ${i + 1} (not in --scenes filter)`);
          continue;
        }

        const scene = config.scenes[i]!;
        const result = await processor.processScene(scene, i, tempDir);
        renderedScenes.push(result.outputPath);

        if (result.generatedSubtitles) {
          generatedSubtitlesMap.set(i, result.generatedSubtitles);
        }
      }

      if (generatedSubtitlesMap.size > 0) {
        await writeSubtitlesToConfig(this.configPath, generatedSubtitlesMap);
        Logger.info(`Updated config with subtitles for ${generatedSubtitlesMap.size} scene(s).`);
      }

      const outputName = this.preview
        ? this.config.outputName.replace(/(\.[^.]+)$/, '_preview$1')
        : this.config.outputName;
      const finalOutput = path.resolve(this.config.basePath, 'output', outputName);
      await ensureDirectoryExists(path.dirname(finalOutput));
      await this.concatenateScenes(renderedScenes, finalOutput, tempDir);

      Logger.success(`Output: ${finalOutput}`);

      if (!this.preview) {
        const wavOutput = finalOutput.replace(/\.[^.]+$/, '.wav');
        await this.extractAudioWav(finalOutput, wavOutput);
        Logger.success(`Audio:  ${wavOutput}`);

        const outputDir = path.dirname(finalOutput);
        await this.generatePosters(config, tempDir, outputDir);
      }
      return finalOutput;
    } finally {
      Logger.info('Cleaning up temp files...');
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {
        Logger.warn(`Failed to clean up: ${tempDir}`);
      });
    }
  }

  private extractAudioWav(videoPath: string, wavPath: string): Promise<void> {
    Logger.info('Extracting audio to WAV...');
    return new Promise((resolve, reject) => {
      const cmd = ffmpeg()
        .input(videoPath)
        .outputOptions(['-vn', '-acodec', 'pcm_s16le', '-ar', '44100', '-ac', '2'])
        .output(wavPath)
        .on('end', () => {
          Logger.success('Audio extraction done.');
          resolve();
        })
        .on('error', (err) => {
          Logger.error(`Audio extraction failed: ${err.message}`);
          reject(err);
        });
      trackFfmpegCommand(cmd);
      cmd.run();
    });
  }

  private async generatePosters(config: ProjectConfig, tempDir: string, outputDir: string): Promise<void> {
    Logger.info('Generating poster frames (scene 1 without subtitles)...');

    const noSubProcessor = new SceneProcessor(config, 'off', false);
    const scene1 = config.scenes[0];
    if (!scene1) return;

    const posterVideo = path.join(tempDir, 'poster_scene.mp4');
    const result = await noSubProcessor.processScene(scene1, 0, tempDir);
    await fs.rename(result.outputPath, posterVideo);

    const count = 5;
    const tasks = Array.from({ length: count }, (_, i) => {
      const time = (i + 1) * 0.1;
      const posterPath = path.join(outputDir, `poster-${i + 1}.jpg`);
      return new Promise<void>((resolve, reject) => {
        const cmd = ffmpeg()
          .input(posterVideo)
          .inputOptions(['-ss', time.toFixed(1)])
          .outputOptions(['-frames:v', '1', '-q:v', '2'])
          .output(posterPath)
          .on('end', () => resolve())
          .on('error', (err) => reject(err));
        trackFfmpegCommand(cmd);
        cmd.run();
      });
    });

    await Promise.all(tasks);
    Logger.success(`Posters: poster-1.jpg ... poster-${count}.jpg`);
  }

  private async concatenateScenes(scenePaths: string[], outputPath: string, tempDir: string): Promise<void> {
    if (scenePaths.length === 0) {
      throw new Error('No scenes to concatenate.');
    }

    if (scenePaths.length === 1) {
      Logger.info('Single scene — copying to output.');
      await fs.copyFile(scenePaths[0]!, outputPath);
      return;
    }

    Logger.info(`Concatenating ${scenePaths.length} scenes...`);
    const listPath = path.join(tempDir, 'concat_list.txt');

    const listContent = scenePaths
      .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
      .join('\n');

    await fs.writeFile(listPath, listContent, 'utf-8');

    return new Promise((resolve, reject) => {
      const cmd = ffmpeg()
        .input(listPath)
        .inputOptions(['-f', 'concat', '-safe', '0'])
        .outputOptions(['-c', 'copy'])
        .output(outputPath)
        .on('start', (cmdline) => {
          Logger.info(`  ffmpeg concat: ${cmdline}`);
        })
        .on('end', () => {
          Logger.success('Concatenation done.');
          resolve();
        })
        .on('error', (err, _stdout, stderr) => {
          Logger.error(`Concatenation failed: ${err.message}`);
          if (stderr) {
            console.error(stderr);
          }
          reject(err);
        });
      trackFfmpegCommand(cmd);
      cmd.run();
    });
  }
}
