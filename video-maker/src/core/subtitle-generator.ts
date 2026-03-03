import path from 'path';
import sharp from 'sharp';
import { SubtitlesConfig, SubtitleWord, SubtitleStyle, ShadowConfig, GlowConfig } from '../config/schema';
import { renderCustomSubtitleImages, computeCustomSubtitleY } from './custom-subtitle-renderer';

// --- Public types ---

export interface SubtitleOverlay {
  pngPath?: string;
  start: number;
  end: number;
  blurMaskPath?: string;
  animate?: boolean;
}

// --- Resolved style (all fields guaranteed present) ---

interface ResolvedShadow {
  color: string;
  blur: number;
  offsetX: number;
  offsetY: number;
}

interface ResolvedGlow {
  color: string;
  blur: number;
}

interface ResolvedStyle {
  fontFamily: string;
  fontSize: number;
  fontColor: string;
  outlineColor: string;
  outlineWidth: number;
  bold: boolean;
  shadow: ResolvedShadow | false;
  glow: ResolvedGlow | false;
}

function resolveDefaultShadow(
  shadow: ShadowConfig | false | undefined,
  fontSize: number,
): ResolvedShadow | false {
  if (shadow === false) return false;

  return {
    color: shadow?.color ?? 'rgba(0,0,0,0.9)',
    blur: shadow?.blur ?? Math.round(fontSize * 0.35),
    offsetX: shadow?.offsetX ?? 0,
    offsetY: shadow?.offsetY ?? Math.round(fontSize * 0.12),
  };
}

function resolveDefaultGlow(
  glow: GlowConfig | false | undefined,
  fontSize: number,
): ResolvedGlow | false {
  if (glow === false) return false;

  return {
    color: glow?.color ?? 'rgba(255,255,255,0.35)',
    blur: glow?.blur ?? Math.round(fontSize * 0.06),
  };
}

function resolveDefaultStyle(
  configStyle: SubtitleStyle | undefined,
  resolution: { width: number; height: number },
): ResolvedStyle {
  const fontSize = configStyle?.fontSize ?? 80;
  const rawFont = configStyle?.fontFamily ?? 'Gilroy';
  return {
    fontFamily: Array.isArray(rawFont) ? rawFont[0]! : rawFont,
    fontSize,
    fontColor: configStyle?.fontColor ?? '#ffffff',
    outlineColor: configStyle?.outlineColor ?? '#000000',
    outlineWidth: configStyle?.outlineWidth ?? 0,
    bold: configStyle?.bold ?? true,
    shadow: resolveDefaultShadow(configStyle?.shadow, fontSize),
    glow: resolveDefaultGlow(configStyle?.glow, fontSize),
  };
}

function resolveWordStyle(word: SubtitleWord, base: ResolvedStyle): ResolvedStyle {
  if (!word.style) return base;
  const fontSize = word.style.fontSize ?? base.fontSize;
  const rawFont = word.style.fontFamily;
  return {
    fontFamily: rawFont ? (Array.isArray(rawFont) ? rawFont[0]! : rawFont) : base.fontFamily,
    fontSize,
    fontColor: word.style.fontColor ?? base.fontColor,
    outlineColor: word.style.outlineColor ?? base.outlineColor,
    outlineWidth: word.style.outlineWidth ?? base.outlineWidth,
    bold: word.style.bold ?? base.bold,
    shadow: word.style.shadow !== undefined
      ? resolveDefaultShadow(word.style.shadow, fontSize)
      : base.shadow,
    glow: word.style.glow !== undefined
      ? resolveDefaultGlow(word.style.glow, fontSize)
      : base.glow,
  };
}

// --- Width-based word grouping ---

function estimateTextWidth(text: string, fontSize: number): number {
  return text.length * fontSize * 0.55;
}

function groupWordsByWidth(
  words: SubtitleWord[],
  maxWidthPx: number,
  maxWords: number | undefined,
  defaultStyle: ResolvedStyle,
): SubtitleWord[][] {
  if (words.length === 0) return [];

  const groups: SubtitleWord[][] = [];
  let current: SubtitleWord[] = [];
  let currentText = '';

  for (const word of words) {
    const style = resolveWordStyle(word, defaultStyle);
    const tentative = currentText.length > 0 ? currentText + ' ' + word.word : word.word;
    const width = estimateTextWidth(tentative, style.fontSize);
    const atMaxWords = maxWords !== undefined && current.length >= maxWords;

    const prevWord = current.length > 0 ? current[current.length - 1]!.word : '';
    const startsNewSentence = current.length > 0
      && /^[A-ZА-ЯЁ]/.test(word.word)
      && /^[a-zа-яё]/.test(prevWord);

    if (current.length > 0 && (width > maxWidthPx || atMaxWords || startsNewSentence)) {
      groups.push(current);
      current = [];
      currentText = '';
    }

    current.push(word);
    currentText = currentText.length > 0 ? currentText + ' ' + word.word : word.word;
  }

  if (current.length > 0) {
    groups.push(current);
  }

  return groups;
}

// --- SVG rendering ---

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Renders ALL words in the group but makes words beyond `visibleCount`
 * transparent. This reserves layout space for future words so that
 * already-visible words don't shift when new ones appear.
 */
function buildSvg(
  allGroupWords: SubtitleWord[],
  visibleCount: number,
  defaultStyle: ResolvedStyle,
  canvasWidth: number,
  canvasHeight: number,
): string {
  const cx = canvasWidth / 2;
  const cy = canvasHeight / 2;

  const tspans = allGroupWords
    .map((w, i) => {
      const s = resolveWordStyle(w, defaultStyle);
      const prefix = i > 0 ? ' ' : '';
      const visible = i < visibleCount;

      const fill = visible ? s.fontColor : 'transparent';
      const stroke = visible && s.outlineWidth > 0 ? s.outlineColor : 'none';

      return [
        `<tspan font-family="${s.fontFamily}" font-size="${s.fontSize}"`,
        ` font-weight="${s.bold ? 'bold' : 'normal'}"`,
        ` fill="${fill}" stroke="${stroke}"`,
        ` stroke-width="${s.outlineWidth}">`,
        escapeXml(prefix + w.word),
        `</tspan>`,
      ].join('');
    })
    .join('');

  const { shadow, glow } = defaultStyle;
  const hasFilter = shadow || glow;

  let defs = '';
  if (hasFilter) {
    const primitives: string[] = [];

    if (shadow) {
      primitives.push(
        `<feGaussianBlur in="SourceAlpha" stdDeviation="${shadow.blur}" result="shBlur"/>`,
        `<feOffset in="shBlur" dx="${shadow.offsetX}" dy="${shadow.offsetY}" result="shOff"/>`,
        `<feFlood flood-color="${shadow.color}" result="shClr"/>`,
        `<feComposite in="shClr" in2="shOff" operator="in" result="sh"/>`,
      );
    }

    if (glow) {
      primitives.push(
        `<feGaussianBlur in="SourceAlpha" stdDeviation="${glow.blur}" result="glBlur"/>`,
        `<feFlood flood-color="${glow.color}" result="glClr"/>`,
        `<feComposite in="glClr" in2="glBlur" operator="in" result="gl"/>`,
      );
    }

    const mergeNodes = [
      shadow ? '<feMergeNode in="sh"/>' : '',
      glow ? '<feMergeNode in="gl"/>' : '',
      '<feMergeNode in="SourceGraphic"/>',
    ].filter(Boolean).join('');

    defs = [
      `<defs><filter id="ts" x="-30%" y="-30%" width="160%" height="160%">`,
      ...primitives,
      `<feMerge>${mergeNodes}</feMerge>`,
      `</filter></defs>`,
    ].join('');
  }

  const filterAttr = hasFilter ? ' filter="url(#ts)"' : '';

  return [
    `<svg width="${canvasWidth}" height="${canvasHeight}" xmlns="http://www.w3.org/2000/svg">`,
    defs,
    `<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central"`,
    ` xml:space="preserve" paint-order="stroke" stroke-linejoin="round"`,
    ` font-family="${defaultStyle.fontFamily}" font-size="${defaultStyle.fontSize}"`,
    ` font-weight="${defaultStyle.bold ? 'bold' : 'normal'}"${filterAttr}>`,
    tspans,
    `</text></svg>`,
  ].join('');
}

// --- Public API ---

/**
 * Renders subtitle overlay PNG images for the basic preset.
 * Words accumulate within width-based groups: each event shows one more word
 * until the line is full, then resets for the next group.
 * Returns overlay entries with PNG paths and timing information.
 */
export async function renderSubtitleImages(
  subtitles: SubtitlesConfig,
  resolution: { width: number; height: number },
  tempDir: string,
  sceneIndex: number,
  preview: boolean = false,
): Promise<SubtitleOverlay[]> {
  if (subtitles.words.length === 0) return [];

  if (subtitles.preset === 'custom') {
    return renderCustomSubtitleImages(subtitles, resolution, tempDir, sceneIndex, preview);
  }

  const defaultStyle = resolveDefaultStyle(subtitles.style, resolution);
  const maxWidthPx = (resolution.width * (subtitles.width ?? 80)) / 100;
  const groups = groupWordsByWidth(subtitles.words, maxWidthPx, subtitles.maxWords, defaultStyle);

  const canvasWidth = resolution.width;
  const canvasHeight = Math.round(defaultStyle.fontSize * 4);
  const reveal = subtitles.revealWords ?? 1;
  const pending: { overlay: SubtitleOverlay; task: Promise<void> }[] = [];
  let eventIndex = 0;

  for (let gi = 0; gi < groups.length; gi++) {
    const group = groups[gi]!;
    const groupEnd =
      gi + 1 < groups.length
        ? groups[gi + 1]![0]!.start
        : group[group.length - 1]!.end;

    for (let wi = 0; wi < group.length; wi += reveal) {
      const visibleCount = Math.min(wi + reveal, group.length);
      const eventStart = group[wi]!.start;
      const nextStep = wi + reveal;
      const eventEnd = nextStep < group.length ? group[nextStep]!.start : groupEnd;

      if (eventEnd <= eventStart) continue;

      const svg = buildSvg(group, visibleCount, defaultStyle, canvasWidth, canvasHeight);
      const pngPath = path.join(tempDir, `s${sceneIndex}_sub${eventIndex}.png`);

      pending.push({
        overlay: { pngPath, start: eventStart, end: eventEnd },
        task: sharp(Buffer.from(svg)).png().toFile(pngPath).then(() => {}),
      });
      eventIndex++;
    }
  }

  await Promise.all(pending.map(p => p.task));

  return pending.map(p => p.overlay);
}

/**
 * Computes the pixel Y coordinate for subtitle overlay placement.
 */
export function computeSubtitleY(
  subtitles: SubtitlesConfig,
  resolution: { width: number; height: number },
): number {
  if (subtitles.preset === 'custom') {
    return computeCustomSubtitleY(subtitles, resolution);
  }

  const defaultStyle = resolveDefaultStyle(subtitles.style, resolution);
  const canvasHeight = Math.round(defaultStyle.fontSize * 4);
  const posY = subtitles.position?.y ?? 85;
  return Math.round((resolution.height * posY) / 100 - canvasHeight / 2);
}
