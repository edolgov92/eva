import { SubtitleWord, SubtitleAlign } from '../config/schema';
import { ScreenGroup, ScreenLine } from '../services/subtitle-refiner';

const GILROY_CHAR_WIDTH = 0.48;
const GREAT_VIBES_CHAR_WIDTH = 0.38;
const MIN_FONT_SIZE = 55;
const MAX_FONT_SIZE = 170;
const ACCENT_COLOR = '#fffda3';

interface LayoutOptions {
  videoWidth: number;
  subtitleWidthPct: number;
}

/**
 * Takes AI-generated screen/line groups and the original timestamped words,
 * then programmatically computes font sizes, alignment, and line numbers.
 * Returns words with all layout properties assigned.
 */
export function computeCustomLayoutFromScreens(
  screens: ScreenGroup[],
  originalWords: SubtitleWord[],
  options: LayoutOptions,
): SubtitleWord[] {
  const maxWidth = options.videoWidth * options.subtitleWidthPct / 100;

  const result: SubtitleWord[] = [];
  let wordIdx = 0;

  for (let screenIdx = 0; screenIdx < screens.length; screenIdx++) {
    const screen = screens[screenIdx]!;
    const screenNum = screenIdx + 1;
    for (let lineIdx = 0; lineIdx < screen.lines.length; lineIdx++) {
      const line = screen.lines[lineIdx]!;
      const lineNum = lineIdx + 1;
      const isCursive = line.accent === 'cursive' || line.accent === 'both';
      const isColor = line.accent === 'color' || line.accent === 'both';
      const fontFamily = isCursive ? 'Great Vibes' : 'Gilroy';
      const charWidth = isCursive ? GREAT_VIBES_CHAR_WIDTH : GILROY_CHAR_WIDTH;
      const lineText = line.words.join(' ');
      const totalChars = lineText.length;

      const longWordCount = line.words.filter(w => w.length >= 6).length;
      const align = (totalChars > 20 || longWordCount >= 2) ? 'center' as SubtitleAlign : pickAlignment();

      const safeZone = align === 'center' ? 0.98 : 0.85;
      const safeWidth = maxWidth * safeZone;

      const idealFontSize = totalChars > 0
        ? Math.floor(safeWidth / (totalChars * charWidth))
        : 80;

      const clampedSize = Math.max(MIN_FONT_SIZE, Math.min(idealFontSize, MAX_FONT_SIZE));
      const isShortLine = line.words.length <= 2 || totalChars <= 10;
      const randomFloor = isShortLine ? 0.98 : 0.95;
      const fontSize = randomInRange(
        Math.max(MIN_FONT_SIZE, Math.round(clampedSize * randomFloor)),
        clampedSize,
      );

      for (const wordText of line.words) {
        if (wordIdx >= originalWords.length) break;

        const original = originalWords[wordIdx]!;
        result.push({
          ...original,
          word: wordText,
          line: lineNum,
          screen: screenNum,
          align,
          style: {
            ...original.style,
            fontSize,
            fontFamily,
            ...(isColor ? { fontColor: ACCENT_COLOR } : {}),
          },
        });
        wordIdx++;
      }
    }
  }

  // If AI returned fewer words, fill remaining with empty strings
  while (wordIdx < originalWords.length) {
    result.push({ ...originalWords[wordIdx]!, word: '' });
    wordIdx++;
  }

  return result;
}

/**
 * Fallback: generates layout when AI grouping is unavailable.
 * Groups words into screens of 2-3 lines, 1-3 words per line.
 */
export function generateFallbackLayout(
  words: SubtitleWord[],
  options: LayoutOptions,
): SubtitleWord[] {
  if (words.length === 0) return [];

  const screens: ScreenGroup[] = [];
  let idx = 0;

  while (idx < words.length) {
    const linesInScreen = Math.random() < 0.7 ? 3 : 2;
    const lines: ScreenLine[] = [];

    for (let l = 0; l < linesInScreen && idx < words.length; l++) {
      const remaining = words.length - idx;
      const wordsInLine = Math.min(
        remaining,
        Math.floor(Math.random() * 3) + 1,
      );
      const lineWords: string[] = [];
      for (let w = 0; w < wordsInLine && idx < words.length; w++) {
        lineWords.push(words[idx]!.word);
        idx++;
      }
      lines.push({ words: lineWords, accent: false });
    }

    screens.push({ lines });
  }

  return computeCustomLayoutFromScreens(screens, words, options);
}

/** Returns true if any word is missing layout properties. */
export function needsCustomLayout(words: SubtitleWord[]): boolean {
  return words.length > 0 && words.some((w) => w.line === undefined);
}

function pickAlignment(): SubtitleAlign {
  const r = Math.random();
  if (r < 0.5) return 'center';
  if (r < 0.75) return 'left';
  return 'right';
}

function randomInRange(min: number, max: number): number {
  if (min >= max) return min;
  return Math.round(min + Math.random() * (max - min));
}
