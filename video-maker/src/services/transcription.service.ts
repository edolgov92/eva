import fs from 'fs';
import OpenAI from 'openai';
import { ffmpeg } from './ffmpeg.service';
import { Logger } from '../utils/logger';
import { trackFfmpegCommand } from '../utils/process-tracker';

export interface WordTimestamp {
  word: string;
  start: number;
  end: number;
}

export interface TranscriptionResult {
  text: string;
  words: WordTimestamp[];
}

/**
 * Extracts audio from a media file as mono MP3 suitable for the Whisper API
 * (small file size, speech-quality bitrate).
 */
export function extractAudioForTranscription(inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const cmd = ffmpeg()
      .input(inputPath)
      .outputOptions(['-vn', '-c:a', 'libmp3lame', '-b:a', '64k', '-ac', '1'])
      .output(outputPath)
      .on('end', () => resolve())
      .on('error', (err) => reject(new Error(`Audio extraction failed: ${err.message}`)));
    trackFfmpegCommand(cmd);
    cmd.run();
  });
}

/**
 * Sends an audio file to the OpenAI Whisper API and returns word-level timestamps.
 * When `prompt` is provided, Whisper uses it as context to improve recognition accuracy.
 */
export async function transcribeAudio(audioPath: string, prompt?: string): Promise<TranscriptionResult> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'OPENAI_API_KEY environment variable is required for subtitle generation. ' +
      'Set it or disable subtitles in the config.',
    );
  }

  const client = new OpenAI({ apiKey });

  const usePrompt = prompt && prompt.split(',').length >= 3 ? prompt : undefined;

  if (usePrompt) {
    Logger.info(`  Sending audio to OpenAI Whisper API (hint: "${usePrompt}")...`);
  } else {
    Logger.info('  Sending audio to OpenAI Whisper API (no hint)...');
  }

  const response = await client.audio.transcriptions.create({
    file: fs.createReadStream(audioPath),
    model: 'whisper-1',
    response_format: 'verbose_json',
    timestamp_granularities: ['word'],
    ...(usePrompt ? { prompt: usePrompt } : {}),
  });

  const raw = response as unknown as Record<string, unknown>;
  const rawWords = (raw.words ?? []) as Array<{ word: string; start: number; end: number }>;

  const words: WordTimestamp[] = rawWords.map((w) => ({
    word: w.word,
    start: w.start,
    end: w.end,
  }));

  Logger.info(`  Transcribed ${words.length} words: "${response.text}"`);

  return { text: response.text, words };
}
