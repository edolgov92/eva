import path from 'path';
import { ffmpeg, FfmpegCommand } from '../services/ffmpeg.service';
import {
  Scene, ProjectConfig, CropOffset, SubtitleMode, SubtitleWord, SubtitlesConfig,
  MediaPart, normalizeMediaConfig, ResolvedMediaConfig,
} from '../config/schema';
import { generateComplexFilter } from '../layouts';
import { Logger } from '../utils/logger';
import { resolveMediaFile, fileExists } from '../utils/file';
import { isImageFile, isVideoFile, getMediaDuration } from '../utils/media';
import { resolvePartsToAbsolute, adjustWordsToSceneTime } from '../utils/parts-mapper';
import { MediaPreprocessor } from './media-preprocessor';
import { extractAudioForTranscription, transcribeAudio } from '../services/transcription.service';
import { refineBasicSubtitles, refineCustomSubtitles } from '../services/subtitle-refiner';
import { renderSubtitleImages, computeSubtitleY, SubtitleOverlay } from './subtitle-generator';
import { trackFfmpegCommand } from '../utils/process-tracker';
import { computeCustomLayoutFromScreens, generateFallbackLayout, needsCustomLayout } from './custom-subtitle-layout';

interface PreparedMedia {
  visualPaths: string[];
  primaryCrop?: CropOffset;
  secondaryCrop?: CropOffset;
  sourceToIndex: Map<string, number>;
}

interface AudioSourceInfo {
  originalPath: string;
  parts: MediaPart[];
}

interface ResolvedAudio {
  inputIndex: number;
  externalPath: string | null;
  resolvedPath: string | null;
}

export interface SceneProcessResult {
  outputPath: string;
  generatedSubtitles?: SubtitleWord[];
}

export class SceneProcessor {
  private readonly preprocessor: MediaPreprocessor;

  constructor(
    private readonly config: ProjectConfig,
    private readonly subtitleMode: SubtitleMode,
    private readonly preview: boolean = false,
    private readonly scenarioMap: Map<number, string> | null = null,
  ) {
    this.preprocessor = new MediaPreprocessor(this.preview);
  }

  async processScene(scene: Scene, index: number, tempDir: string): Promise<SceneProcessResult> {
    const outputPath = path.join(tempDir, `scene_${String(index).padStart(3, '0')}.mp4`);
    Logger.info(`Processing scene ${index + 1}/${this.config.scenes.length} [${scene.layout}]`);

    const prepared = await this.prepareMedia(scene, index, tempDir);

    const command = ffmpeg();
    let nextInputIndex = 0;

    for (const filePath of prepared.visualPaths) {
      await this.addMediaInput(command, filePath);
      nextInputIndex++;
    }

    const audio = await this.resolveAudio(scene, prepared, nextInputIndex, tempDir, index);
    if (audio.externalPath) {
      command.input(audio.externalPath);
    }

    const sceneDuration = await this.resolveSceneDuration(scene, prepared, audio);

    const effectiveResolution = this.preview
      ? { width: 360, height: 640 }
      : this.config.resolution;

    let filterString = generateComplexFilter({
      scene,
      resolution: effectiveResolution,
      primaryCrop: prepared.primaryCrop,
      secondaryCrop: prepared.secondaryCrop,
    });

    // --- Subtitle handling ---
    let generatedSubtitles: SubtitleWord[] | undefined;
    let subtitlesForRender: SubtitlesConfig | null = null;

    const audioSource = this.getAudioSourceInfo(scene);

    if (this.subtitleMode !== 'off') {
      const shouldGenerate =
        this.subtitleMode === 'force' ||
        (this.subtitleMode === 'auto' && (!scene.subtitles || scene.subtitles.words.length === 0));

      const transcriptionPath = audioSource?.originalPath ?? audio.resolvedPath;

      if (shouldGenerate && transcriptionPath) {
        try {
          const scenarioText = this.scenarioMap?.get(index) ?? undefined;
          const hintEnabled = scene.whisperHint !== false;
          const whisperHint = hintEnabled && scenarioText ? extractKeyTerms(scenarioText) : undefined;
          const mp3Path = path.join(tempDir, `s${index}_whisper.mp3`);
          Logger.info(`  Extracting audio for transcription (scene ${index + 1})...`);
          await extractAudioForTranscription(transcriptionPath, mp3Path);
          const result = await transcribeAudio(mp3Path, whisperHint);

          if (result.words.length > 0) {
            let newWords: SubtitleWord[] = result.words.map((w) => ({
              word: w.word,
              start: parseFloat(w.start.toFixed(2)),
              end: parseFloat(w.end.toFixed(2)),
            }));

            const preset = scene.subtitles?.preset ?? 'basic';
            const layoutOptions = {
              videoWidth: this.config.resolution.width,
              subtitleWidthPct: scene.subtitles?.width ?? 60,
            };

            try {
              if (preset === 'custom') {
                const refineResult = await refineCustomSubtitles(newWords, {
                  ...layoutOptions,
                  defaultFontSize: (scene.subtitles?.style?.fontSize as number) ?? 80,
                }, scenarioText);

                if (refineResult.screens.length > 0) {
                  newWords = computeCustomLayoutFromScreens(
                    refineResult.screens, newWords, layoutOptions,
                  );
                } else {
                  newWords = generateFallbackLayout(newWords, layoutOptions);
                }
              } else {
                newWords = await refineBasicSubtitles(newWords, scenarioText);
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              Logger.warn(`  AI subtitle refinement failed: ${msg} — using raw transcription`);
              if (preset === 'custom') {
                newWords = generateFallbackLayout(newWords, layoutOptions);
              }
            }

            newWords = newWords.filter((w) => w.word.trim().length > 0);
            generatedSubtitles = newWords;

            subtitlesForRender = {
              preset,
              width: scene.subtitles?.width ?? 60,
              revealWords: scene.subtitles?.revealWords ?? 10,
              revealLines: scene.subtitles?.revealLines ?? 1,
              maxWords: scene.subtitles?.maxWords ?? 2,
              position: scene.subtitles?.position,
              style: scene.subtitles?.style,
              words: newWords,
            };
          } else {
            Logger.warn(`  No words detected in scene ${index + 1} — skipping subtitles.`);
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          Logger.error(`  Transcription failed for scene ${index + 1}: ${message}`);
          Logger.warn('  Continuing without subtitles for this scene.');
        }
      }

      if (!subtitlesForRender && scene.subtitles && scene.subtitles.words.length > 0) {
        const filteredWords = scene.subtitles.words.filter((w) => w.word.trim().length > 0);
        subtitlesForRender = { ...scene.subtitles, words: filteredWords };
      }
    }

    // Adjust subtitle timestamps from absolute (original file) to scene-relative time
    if (subtitlesForRender && audioSource && audioSource.parts.length > 0) {
      const totalOrigDuration = await getMediaDuration(audioSource.originalPath);
      const absParts = resolvePartsToAbsolute(audioSource.parts, totalOrigDuration);
      const adjustedWords = adjustWordsToSceneTime(subtitlesForRender.words, absParts);
      subtitlesForRender = { ...subtitlesForRender, words: adjustedWords };
      Logger.info(`  Adjusted ${adjustedWords.length} subtitle words to scene timeline (offset from parts)`);
    }

    if (subtitlesForRender && subtitlesForRender.preset === 'custom' && needsCustomLayout(subtitlesForRender.words)) {
      Logger.info(`  Generating fallback custom layout for scene ${index + 1}...`);
      const layoutOptions = {
        videoWidth: this.config.resolution.width,
        subtitleWidthPct: subtitlesForRender.width ?? 60,
      };
      const enrichedWords = generateFallbackLayout(subtitlesForRender.words, layoutOptions);
      subtitlesForRender = { ...subtitlesForRender, words: enrichedWords };
      generatedSubtitles = enrichedWords;
    }

    if (subtitlesForRender && subtitlesForRender.words.length > 0) {
      const overlays = await renderSubtitleImages(
        subtitlesForRender, this.config.resolution, tempDir, index, this.preview,
      );
      if (overlays.length > 0) {
        filterString = this.appendSubtitleOverlays(
          command, filterString, overlays, nextInputIndex + (audio.externalPath ? 1 : 0),
          this.config.resolution, subtitlesForRender,
        );
        Logger.info(`  Applied subtitles: ${subtitlesForRender.words.length} words (${overlays.length} overlays)`);
      }
    }

    command.complexFilter(filterString);

    const fps = this.preview ? '10' : '30';
    const outputOptions = [
      '-map', '[outv]',
      '-c:v', 'libx264',
      '-preset', this.preview ? 'ultrafast' : 'fast',
      '-crf', this.preview ? '35' : '23',
      '-pix_fmt', 'yuv420p',
      '-r', fps,
      '-threads', '0',
    ];

    if (audio.inputIndex >= 0) {
      outputOptions.push('-map', `${audio.inputIndex}:a`, '-c:a', 'aac', '-b:a', '192k');
    }

    if (sceneDuration !== null) {
      outputOptions.push('-t', sceneDuration.toFixed(3));
    }

    command.outputOptions(outputOptions);
    command.output(outputPath);

    const renderedPath = await this.executeCommand(command, index, outputPath);
    return { outputPath: renderedPath, generatedSubtitles };
  }

  // --- Media preparation ---

  private async prepareMedia(scene: Scene, sceneIndex: number, tempDir: string): Promise<PreparedMedia> {
    const visualPaths: string[] = [];
    const sourceToIndex = new Map<string, number>();
    let primaryCrop: CropOffset | undefined;
    let secondaryCrop: CropOffset | undefined;

    if ('primary' in scene) {
      const config = normalizeMediaConfig(scene.primary);
      primaryCrop = config.crop;
      const originalPath = resolveMediaFile(this.config.basePath, config.file);
      const filePath = await this.resolveAndPreprocess(config, tempDir, `s${sceneIndex}_pri`);
      sourceToIndex.set(originalPath, visualPaths.length);
      visualPaths.push(filePath);
    }

    if ('secondary' in scene) {
      const config = normalizeMediaConfig(scene.secondary);
      secondaryCrop = config.crop;
      const originalPath = resolveMediaFile(this.config.basePath, config.file);
      const filePath = await this.resolveAndPreprocess(config, tempDir, `s${sceneIndex}_sec`);
      sourceToIndex.set(originalPath, visualPaths.length);
      visualPaths.push(filePath);
    }

    return { visualPaths, primaryCrop, secondaryCrop, sourceToIndex };
  }

  private async resolveAndPreprocess(
    config: ResolvedMediaConfig,
    tempDir: string,
    prefix: string,
  ): Promise<string> {
    const filePath = resolveMediaFile(this.config.basePath, config.file);
    await this.validateFile(filePath);

    if (config.parts && config.parts.length > 0) {
      return this.preprocessor.extractParts(filePath, config.parts, tempDir, prefix);
    }

    return filePath;
  }

  // --- Audio resolution ---

  private async resolveAudio(
    scene: Scene,
    prepared: PreparedMedia,
    nextInputIndex: number,
    tempDir: string,
    sceneIndex: number,
  ): Promise<ResolvedAudio> {
    if (scene.audios && scene.audios.length > 0) {
      const audioConfig = normalizeMediaConfig(scene.audios[0]!);
      const originalPath = resolveMediaFile(this.config.basePath, audioConfig.file);

      if (audioConfig.parts && audioConfig.parts.length > 0) {
        await this.validateFile(originalPath);
        const processedPath = await this.preprocessor.extractParts(
          originalPath, audioConfig.parts, tempDir, `s${sceneIndex}_aud`,
        );
        return { inputIndex: nextInputIndex, externalPath: processedPath, resolvedPath: processedPath };
      }

      const existingIndex = prepared.sourceToIndex.get(originalPath);
      if (existingIndex !== undefined) {
        return { inputIndex: existingIndex, externalPath: null, resolvedPath: prepared.visualPaths[existingIndex]! };
      }

      await this.validateFile(originalPath);
      return { inputIndex: nextInputIndex, externalPath: originalPath, resolvedPath: originalPath };
    }

    if ('primary' in scene && prepared.visualPaths.length > 0) {
      const primaryPath = prepared.visualPaths[0]!;
      if (isVideoFile(primaryPath)) {
        return { inputIndex: 0, externalPath: null, resolvedPath: primaryPath };
      }
    }

    return { inputIndex: -1, externalPath: null, resolvedPath: null };
  }

  private async resolveSceneDuration(
    scene: Scene,
    prepared: PreparedMedia,
    audio: ResolvedAudio,
  ): Promise<number | null> {
    if (scene.duration) {
      return scene.duration;
    }

    if ('primary' in scene && prepared.visualPaths.length > 0) {
      const primaryPath = prepared.visualPaths[0]!;
      if (isVideoFile(primaryPath)) {
        return getMediaDuration(primaryPath);
      }
    }

    if (audio.resolvedPath) {
      return getMediaDuration(audio.resolvedPath);
    }

    return null;
  }

  /**
   * Determines the original (untrimmed) audio source file and its parts
   * so that subtitle timestamps can be stored as absolute and adjusted at render time.
   */
  private getAudioSourceInfo(scene: Scene): AudioSourceInfo | null {
    if (scene.audios && scene.audios.length > 0) {
      const audioConfig = normalizeMediaConfig(scene.audios[0]!);
      const originalPath = resolveMediaFile(this.config.basePath, audioConfig.file);

      if (audioConfig.parts && audioConfig.parts.length > 0) {
        return { originalPath, parts: audioConfig.parts };
      }

      if ('primary' in scene) {
        const primaryConfig = normalizeMediaConfig(scene.primary);
        const primaryPath = resolveMediaFile(this.config.basePath, primaryConfig.file);
        if (originalPath === primaryPath && primaryConfig.parts && primaryConfig.parts.length > 0) {
          return { originalPath, parts: primaryConfig.parts };
        }
      }

      return { originalPath, parts: [] };
    }

    if ('primary' in scene) {
      const config = normalizeMediaConfig(scene.primary);
      const originalPath = resolveMediaFile(this.config.basePath, config.file);
      return { originalPath, parts: config.parts ?? [] };
    }

    return null;
  }

  // --- Helpers ---

  private async addMediaInput(command: FfmpegCommand, filePath: string): Promise<void> {
    await this.validateFile(filePath);

    if (isImageFile(filePath)) {
      const imgFps = this.preview ? '10' : '30';
      command.input(filePath).inputOptions(['-loop', '1', '-framerate', imgFps]);
    } else {
      command.input(filePath);
    }
  }

  private async validateFile(filePath: string): Promise<void> {
    if (!(await fileExists(filePath))) {
      throw new Error(`Media file not found: ${filePath}`);
    }
  }

  /**
   * Adds subtitle PNG images as looped inputs and builds a chain of
   * overlay filters with time-based enable expressions.
   */
  private appendSubtitleOverlays(
    command: FfmpegCommand,
    filterString: string,
    overlays: SubtitleOverlay[],
    nextInputIndex: number,
    resolution: { width: number; height: number },
    subtitles: SubtitlesConfig,
  ): string {
    const blurOverlays = overlays.filter((o) => o.blurMaskPath && !o.pngPath);
    const textOverlays = overlays.filter((o) => o.pngPath);

    let inputIdx = nextInputIndex;

    const fps = this.preview ? '10' : '30';

    const blurInputs: { maskIdx: number; ov: SubtitleOverlay }[] = [];
    for (const ov of blurOverlays) {
      command.input(ov.blurMaskPath!).inputOptions(['-loop', '1', '-framerate', fps]);
      blurInputs.push({ maskIdx: inputIdx++, ov });
    }

    const textInputs: { textIdx: number; ov: SubtitleOverlay }[] = [];
    for (const ov of textOverlays) {
      command.input(ov.pngPath!).inputOptions(['-loop', '1', '-framerate', fps]);
      textInputs.push({ textIdx: inputIdx++, ov });
    }

    const y = computeSubtitleY(subtitles, resolution);
    const blurStrength = 40;

    const lastIdx = filterString.lastIndexOf('[outv]');
    let result = filterString.substring(0, lastIdx) + '[outv_nosub]';
    result += filterString.substring(lastIdx + '[outv]'.length);

    const animDur = 0.5;
    const animOffset = 40;

    let prevLabel = 'outv_nosub';
    let effectiveY = y;

    if (this.preview) {
      effectiveY = Math.round(y * 640 / resolution.height);
    }

    if (blurInputs.length > 0) {
      result += `;[${prevLabel}]split[_origBase][_toBlur]`;
      result += `;[_toBlur]gblur=sigma=${blurStrength}[_blurred]`;

      const splitLabels = blurInputs.map((_, i) => `_bc${i}`);
      result += `;[_blurred]split=${blurInputs.length}${splitLabels.map((l) => `[${l}]`).join('')}`;

      prevLabel = '_origBase';
      for (let i = 0; i < blurInputs.length; i++) {
        const { maskIdx, ov } = blurInputs[i]!;
        const start = ov.start.toFixed(3);
        const end = ov.end.toFixed(3);
        const maskLabel = `_msk${i}`;
        const mergedLabel = `_bm${i}`;
        const outLabel = `_bo${i}`;

        result += `;[${maskIdx}:v]format=rgba,colorchannelmixer=aa=0:ar=1[${maskLabel}]`;
        result += `;[${splitLabels[i]}][${maskLabel}]alphamerge[${mergedLabel}]`;
        result += `;[${prevLabel}][${mergedLabel}]overlay=0:0:enable='between(t\\,${start}\\,${end})'[${outLabel}]`;
        prevLabel = outLabel;
      }
    }

    for (let i = 0; i < textInputs.length; i++) {
      const { textIdx, ov } = textInputs[i]!;
      const isLast = i === textInputs.length - 1;
      const start = ov.start.toFixed(3);
      const end = ov.end.toFixed(3);
      const useAnim = ov.animate === true && !this.preview;

      const textInputLabel = `${textIdx}:v`;
      let textSrc: string;
      let yExpr: string;

      if (this.preview) {
        const scaledLabel = `_ss${i}`;
        result += `;[${textInputLabel}]scale=360:-1[${scaledLabel}]`;
        textSrc = scaledLabel;
        yExpr = `${effectiveY}`;
      } else if (useAnim) {
        const fadedLabel = `_tf${i}`;
        result += `;[${textInputLabel}]fade=in:st=${start}:d=${animDur}:alpha=1[${fadedLabel}]`;
        textSrc = fadedLabel;
        yExpr = `'${effectiveY}+${animOffset}*pow(max(1-max(t-${start}\\,0)/${animDur}\\,0)\\,7)'`;
      } else {
        textSrc = textInputLabel;
        yExpr = `${effectiveY}`;
      }

      const outLabel = isLast ? 'outv' : `_sub${i}`;
      result += `;[${prevLabel}][${textSrc}]overlay=x=0:y=${yExpr}:enable='between(t\\,${start}\\,${end})'[${outLabel}]`;
      prevLabel = outLabel;
    }

    if (blurInputs.length === 0 && textInputs.length === 0) {
      result = result.replace('[outv_nosub]', '[outv]');
    } else if (textInputs.length === 0 && blurInputs.length > 0) {
      result = result.replace(`[${prevLabel}]`, '') + `[${prevLabel}]`;
      const finalReplace = result.lastIndexOf(`[${prevLabel}]`);
      result = result.substring(0, finalReplace) + '[outv]';
    }

    return result;
  }

  private executeCommand(command: FfmpegCommand, index: number, outputPath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      trackFfmpegCommand(command);
      command
        .on('start', (cmdline) => {
          Logger.info(`  ffmpeg: ${cmdline}`);
        })
        .on('end', () => {
          Logger.success(`  Scene ${index + 1} done.`);
          resolve(outputPath);
        })
        .on('error', (err, _stdout, stderr) => {
          Logger.error(`Scene ${index + 1} failed: ${err.message}`);
          if (stderr) {
            console.error(stderr);
          }
          reject(err);
        })
        .run();
    });
  }
}

/**
 * Extracts key terms (proper nouns, brands, numbers) from scenario text
 * for use as a brief Whisper prompt hint. Full text confuses Whisper
 * and causes it to hallucinate words from the script.
 */
const COMMON_CAPITALIZED = new Set([
  'Да', 'Нет', 'Но', 'И', 'А', 'Не', 'Ну', 'Он', 'Она', 'Они', 'Мы', 'Вы',
  'Это', 'Вот', 'Тут', 'Там', 'Мне', 'Его', 'Её', 'Их', 'Нам', 'Вам',
  'Что', 'Как', 'Где', 'Кто', 'Так', 'Уже', 'Ещё', 'Еще', 'При', 'Для',
  'The', 'And', 'But', 'Or', 'In', 'On', 'At', 'To', 'Is', 'It', 'He', 'She',
]);

function extractKeyTerms(text: string): string {
  const words = text.split(/\s+/);
  const terms = new Set<string>();

  for (const word of words) {
    const clean = word.replace(/[.,!?;:—""«»()''"]/g, '');
    if (!clean || clean.length < 3) continue;

    const isCapitalized = clean[0] === clean[0]!.toUpperCase()
      && clean[0] !== clean[0]!.toLowerCase();
    const hasDigit = /\d/.test(clean);

    if (COMMON_CAPITALIZED.has(clean)) continue;

    if (isCapitalized || hasDigit) {
      terms.add(clean);
    }
  }

  const result = [...terms].join(', ');
  return result || '';
}
