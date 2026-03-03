import path from 'path';
import sharp from 'sharp';
import { SubtitlesConfig, SubtitleWord, SubtitleStyle, ShadowConfig, GlowConfig, BackdropConfig } from '../config/schema';
import { SubtitleOverlay } from './subtitle-generator';

// --- Resolved types ---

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

interface ResolvedBackdrop {
  color: string;
  blur: number;
  padding: number;
}

interface LineInfo {
  words: SubtitleWord[];
  align: 'left' | 'center' | 'right';
  fontSize: number;
  fontFamily: string;
  fontColor: string;
  bold: boolean;
  outlineColor: string;
  outlineWidth: number;
}

interface Screen {
  lines: LineInfo[];
  start: number;
  end: number;
}

// --- Style helpers ---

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

function resolveDefaultBackdrop(
  backdrop: BackdropConfig | false | undefined,
  fontSize: number,
): ResolvedBackdrop | false {
  if (backdrop === false) return false;
  return {
    color: backdrop?.color ?? 'rgba(0,0,0,0.55)',
    blur: backdrop?.blur ?? 90,
    padding: backdrop?.padding ?? Math.round(fontSize * 0.85),
  };
}

function resolveFont(raw: string | string[] | undefined, fallback: string): string {
  if (!raw) return fallback;
  return Array.isArray(raw) ? raw[0]! : raw;
}

// --- Grouping ---

function groupWordsIntoScreens(
  words: SubtitleWord[],
  globalStyle: SubtitleStyle | undefined,
): Screen[] {
  if (words.length === 0) return [];

  const defaultFontSize = globalStyle?.fontSize ?? 80;
  const defaultFontFamily = resolveFont(globalStyle?.fontFamily, 'Gilroy');
  const defaultFontColor = globalStyle?.fontColor ?? '#ffffff';
  const defaultBold = globalStyle?.bold ?? true;
  const defaultOutlineColor = globalStyle?.outlineColor ?? '#000000';
  const defaultOutlineWidth = globalStyle?.outlineWidth ?? 0;

  const screens: Screen[] = [];
  let currentLines: LineInfo[] = [];
  let prevLineNum = 0;
  let prevScreenNum = words[0]?.screen ?? 0;

  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const lineNum = word.line ?? 1;
    const screenNum = word.screen ?? 0;

    const isNewScreen = currentLines.length > 0 && (
      (screenNum > 0 && screenNum !== prevScreenNum) ||
      (screenNum === 0 && lineNum < prevLineNum)
    );

    if (isNewScreen) {
      screens.push(buildScreen(currentLines, words, i));
      currentLines = [];
    }

    const existingLine = currentLines.find(
      (l) => l.words.length > 0 && (l.words[0]!.line ?? 1) === lineNum,
    );

    if (existingLine) {
      existingLine.words.push(word);
    } else {
      currentLines.push({
        words: [word],
        align: word.align ?? 'center',
        fontSize: word.style?.fontSize ?? defaultFontSize,
        fontFamily: resolveFont(word.style?.fontFamily, defaultFontFamily),
        fontColor: word.style?.fontColor ?? defaultFontColor,
        bold: word.style?.bold ?? defaultBold,
        outlineColor: word.style?.outlineColor ?? defaultOutlineColor,
        outlineWidth: word.style?.outlineWidth ?? defaultOutlineWidth,
      });
    }

    prevLineNum = lineNum;
    prevScreenNum = screenNum;
  }

  if (currentLines.length > 0) {
    screens.push(buildScreen(currentLines, words, words.length));
  }

  enforceMinLastLineDuration(screens);

  return screens;
}

function buildScreen(lines: LineInfo[], allWords: SubtitleWord[], nextWordIdx: number): Screen {
  const firstWord = lines[0]!.words[0]!;
  const lastLine = lines[lines.length - 1]!;
  const lastWord = lastLine.words[lastLine.words.length - 1]!;

  const start = firstWord.start;
  const end = nextWordIdx < allWords.length ? allWords[nextWordIdx]!.start : lastWord.end;

  return { lines, start, end };
}

const MIN_LAST_LINE_DURATION = 0.5;

function enforceMinLastLineDuration(screens: Screen[]): void {
  for (let i = 0; i < screens.length; i++) {
    const screen = screens[i]!;
    if (screen.lines.length < 2) continue;

    const lastLine = screen.lines[screen.lines.length - 1]!;
    const lastLineStart = lastLine.words[0]!.start;
    const minEnd = lastLineStart + MIN_LAST_LINE_DURATION;

    if (screen.end < minEnd) {
      screen.end = minEnd;
      if (i + 1 < screens.length && screens[i + 1]!.start < minEnd) {
        screens[i + 1]!.start = minEnd;
      }
    }
  }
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

function textAnchor(align: 'left' | 'center' | 'right'): string {
  if (align === 'left') return 'start';
  if (align === 'right') return 'end';
  return 'middle';
}

function xPosition(align: 'left' | 'center' | 'right', canvasWidth: number, margin: number): number {
  if (align === 'left') return margin;
  if (align === 'right') return canvasWidth - margin;
  return canvasWidth / 2;
}

function computeTextBlockBounds(
  screen: Screen,
  visibleLineCount: number,
  canvasWidth: number,
  canvasHeight: number,
  widthPercent: number,
  padding: number,
): { top: number; bottom: number; left: number; width: number; height: number; rx: number } {
  const spacingFactor = 0.75;
  const contentWidth = Math.round(canvasWidth * widthPercent / 100);
  const margin = Math.round((canvasWidth - contentWidth) / 2);

  const linePositions: { baseline: number; fontSize: number }[] = [];
  if (screen.lines.length > 0) {
    let blockHeight = screen.lines[0]!.fontSize * 0.8;
    for (let i = 1; i < screen.lines.length; i++) {
      blockHeight += Math.max(screen.lines[i - 1]!.fontSize, screen.lines[i]!.fontSize) * spacingFactor;
    }
    blockHeight += screen.lines[screen.lines.length - 1]!.fontSize * 0.15;

    const startY = (canvasHeight - blockHeight) / 2;
    const firstBaseline = startY + screen.lines[0]!.fontSize * 0.8;
    linePositions.push({ baseline: firstBaseline, fontSize: screen.lines[0]!.fontSize });

    for (let i = 1; i < screen.lines.length; i++) {
      const prev = screen.lines[i - 1]!;
      const curr = screen.lines[i]!;
      const advance = Math.max(prev.fontSize, curr.fontSize) * spacingFactor;
      linePositions.push({ baseline: linePositions[i - 1]!.baseline + advance, fontSize: curr.fontSize });
    }
  }

  const firstPos = linePositions[0]!;
  const lastIdx = Math.min(visibleLineCount, linePositions.length) - 1;
  const lastPos = linePositions[lastIdx]!;

  const top = firstPos.baseline - firstPos.fontSize * 0.8 - padding;
  const bottom = lastPos.baseline + lastPos.fontSize * 0.2 + padding;
  const left = margin - padding;
  const w = contentWidth + padding * 2;

  return { top, bottom, left, width: w, height: bottom - top, rx: Math.round(padding * 0.6) };
}

function estimateTextWidth(line: LineInfo): number {
  const text = line.words.map((w) => w.word).join(' ');
  const charFactor = line.bold ? 0.78 : 0.72;
  return Math.ceil(text.length * line.fontSize * charFactor);
}

async function generateBlurMask(
  screen: Screen,
  visibleLineCount: number,
  canvasWidth: number,
  canvasHeight: number,
  videoWidth: number,
  videoHeight: number,
  subtitleY: number,
  widthPercent: number,
  backdrop: ResolvedBackdrop,
  outputPath: string,
): Promise<void> {
  const padding = backdrop.padding;
  const sigma = Math.max(backdrop.blur, 1);
  const spacingFactor = 0.75;

  const linePositions: { baseline: number; fontSize: number }[] = [];
  if (screen.lines.length > 0) {
    const first = screen.lines[0]!;
    let blockHeight = first.fontSize * 0.8;
    for (let i = 1; i < screen.lines.length; i++) {
      blockHeight += Math.max(screen.lines[i - 1]!.fontSize, screen.lines[i]!.fontSize) * spacingFactor;
    }
    blockHeight += screen.lines[screen.lines.length - 1]!.fontSize * 0.15;

    const startY = (canvasHeight - blockHeight) / 2;
    linePositions.push({ baseline: startY + first.fontSize * 0.8, fontSize: first.fontSize });

    for (let i = 1; i < screen.lines.length; i++) {
      const prev = screen.lines[i - 1]!;
      const curr = screen.lines[i]!;
      const advance = Math.max(prev.fontSize, curr.fontSize) * spacingFactor;
      linePositions.push({ baseline: linePositions[i - 1]!.baseline + advance, fontSize: curr.fontSize });
    }
  }

  const contentWidth = Math.round(canvasWidth * widthPercent / 100);
  const margin = Math.round((canvasWidth - contentWidth) / 2);

  const rects: string[] = [];
  const count = Math.min(visibleLineCount, screen.lines.length);

  for (let i = 0; i < count; i++) {
    const line = screen.lines[i]!;
    const pos = linePositions[i]!;

    const textW = estimateTextWidth(line);
    const lineWidth = Math.min(textW + padding * 2, contentWidth + padding * 2);

    const lineTop = pos.baseline - pos.fontSize * 0.8 - padding;
    const lineBottom = pos.baseline + pos.fontSize * 0.2 + padding;
    const lineHeight = lineBottom - lineTop;

    let lineX: number;
    if (line.align === 'left') {
      lineX = margin - padding;
    } else if (line.align === 'right') {
      lineX = canvasWidth - margin + padding - lineWidth;
    } else {
      lineX = (canvasWidth - lineWidth) / 2;
    }

    const absTop = Math.max(0, Math.round(subtitleY + lineTop));
    const absLeft = Math.max(0, Math.round(lineX));
    const rectW = Math.min(Math.round(lineWidth), videoWidth - absLeft);
    const rectH = Math.min(Math.round(lineHeight), videoHeight - absTop);
    const rx = Math.round(rectH * 0.3);

    rects.push(`<rect x="${absLeft}" y="${absTop}" width="${rectW}" height="${rectH}" rx="${rx}" fill="white"/>`);
  }

  const svg = [
    `<svg width="${videoWidth}" height="${videoHeight}" xmlns="http://www.w3.org/2000/svg">`,
    `<rect width="100%" height="100%" fill="black"/>`,
    ...rects,
    `</svg>`,
  ].join('');

  await sharp(Buffer.from(svg))
    .blur(sigma)
    .removeAlpha()
    .png()
    .toFile(outputPath);
}

function buildCustomSvg(
  screen: Screen,
  visibleLineCount: number,
  canvasWidth: number,
  canvasHeight: number,
  widthPercent: number,
  shadow: ResolvedShadow | false,
  glow: ResolvedGlow | false,
  backdrop: ResolvedBackdrop | false,
  visibleRange?: { from: number; to: number },
): string {
  const hasFilter = shadow || glow;
  const contentWidth = Math.round(canvasWidth * widthPercent / 100);
  const margin = Math.round((canvasWidth - contentWidth) / 2);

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

    defs += [
      `<filter id="ts" x="-30%" y="-30%" width="160%" height="160%">`,
      ...primitives,
      `<feMerge>${mergeNodes}</feMerge>`,
      `</filter>`,
    ].join('');
  }

  if (defs) defs = `<defs>${defs}</defs>`;

  const filterAttr = hasFilter ? ' filter="url(#ts)"' : '';

  // Tight vertical layout: baseline advance = max(prev, curr) * 0.75
  // Gives uniform visual density regardless of font size differences
  const spacingFactor = 0.75;

  const linePositions: { baseline: number; fontSize: number }[] = [];
  if (screen.lines.length > 0) {
    const first = screen.lines[0]!;
    // Compute total block height to center it vertically
    let blockHeight = first.fontSize * 0.8; // first line ascent
    for (let i = 1; i < screen.lines.length; i++) {
      blockHeight += Math.max(screen.lines[i - 1]!.fontSize, screen.lines[i]!.fontSize) * spacingFactor;
    }
    blockHeight += screen.lines[screen.lines.length - 1]!.fontSize * 0.15; // last line descent

    const startY = (canvasHeight - blockHeight) / 2;
    const firstBaseline = startY + first.fontSize * 0.8;
    linePositions.push({ baseline: firstBaseline, fontSize: first.fontSize });

    for (let i = 1; i < screen.lines.length; i++) {
      const prev = screen.lines[i - 1]!;
      const curr = screen.lines[i]!;
      const advance = Math.max(prev.fontSize, curr.fontSize) * spacingFactor;
      linePositions.push({
        baseline: linePositions[i - 1]!.baseline + advance,
        fontSize: curr.fontSize,
      });
    }
  }

  const textElements = screen.lines.map((line, lineIdx) => {
    const visible = visibleRange
      ? (lineIdx >= visibleRange.from && lineIdx < visibleRange.to)
      : lineIdx < visibleLineCount;
    const pos = linePositions[lineIdx]!;
    const y = pos.baseline;

    const x = xPosition(line.align, canvasWidth, margin);
    const anchor = textAnchor(line.align);

    const fill = visible ? line.fontColor : 'transparent';
    const stroke = visible && line.outlineWidth > 0 ? line.outlineColor : 'none';

    const text = line.words.map((w) => w.word).join(' ');

    return [
      `<text x="${x}" y="${Math.round(y)}" text-anchor="${anchor}" dominant-baseline="auto"`,
      ` xml:space="preserve" paint-order="stroke" stroke-linejoin="round"`,
      ` font-family="${line.fontFamily}" font-size="${line.fontSize}"`,
      ` font-weight="${line.bold ? 'bold' : 'normal'}"`,
      ` fill="${fill}" stroke="${stroke}" stroke-width="${line.outlineWidth}"${filterAttr}>`,
      escapeXml(text),
      `</text>`,
    ].join('');
  });

  return [
    `<svg width="${canvasWidth}" height="${canvasHeight}" xmlns="http://www.w3.org/2000/svg">`,
    defs,
    ...textElements,
    `</svg>`,
  ].join('');
}

// --- Public API ---

export async function renderCustomSubtitleImages(
  subtitles: SubtitlesConfig,
  resolution: { width: number; height: number },
  tempDir: string,
  sceneIndex: number,
  preview: boolean = false,
): Promise<SubtitleOverlay[]> {
  if (subtitles.words.length === 0) return [];

  const screens = groupWordsIntoScreens(subtitles.words, subtitles.style);
  if (screens.length === 0) return [];

  const baseFontSize = subtitles.style?.fontSize ?? 80;
  const shadow = resolveDefaultShadow(subtitles.style?.shadow, baseFontSize);
  const glow = resolveDefaultGlow(subtitles.style?.glow, baseFontSize);
  const backdrop = resolveDefaultBackdrop(subtitles.style?.backdrop, baseFontSize);

  const canvasWidth = resolution.width;
  const widthPercent = subtitles.width ?? 60;

  const maxFontInAny = screens.reduce(
    (mx, s) => Math.max(mx, ...s.lines.map((l) => l.fontSize)), 0,
  );
  const maxBlockHeight = screens.reduce((mx, s) => {
    let h = s.lines[0]!.fontSize * 0.8;
    for (let i = 1; i < s.lines.length; i++) {
      h += Math.max(s.lines[i - 1]!.fontSize, s.lines[i]!.fontSize) * 0.75;
    }
    h += s.lines[s.lines.length - 1]!.fontSize * 0.15;
    return Math.max(mx, h);
  }, 0);
  const canvasHeight = Math.round(Math.max(maxBlockHeight * 2.5, maxFontInAny * 5));

  const reveal = subtitles.revealLines ?? 1;
  const overlays: SubtitleOverlay[] = [];
  let eventIndex = 0;

  interface PendingOverlay {
    overlay: SubtitleOverlay;
    task: Promise<void>;
  }

  const pending: PendingOverlay[] = [];

  for (let si = 0; si < screens.length; si++) {
    const screen = screens[si]!;
    const lineCount = screen.lines.length;

    for (let li = 0; li < lineCount; li += reveal) {
      const visibleCount = Math.min(li + reveal, lineCount);

      const rawStepStart = screen.lines[li]!.words[0]!.start;
      const stepStart = Math.max(rawStepStart, screen.start);
      const nextStep = li + reveal;
      const stepEnd = nextStep < lineCount
        ? Math.max(screen.lines[nextStep]!.words[0]!.start, screen.start)
        : screen.end;

      if (stepEnd <= stepStart) continue;

      const textSvg = buildCustomSvg(
        screen, visibleCount, canvasWidth, canvasHeight,
        widthPercent, shadow, glow, backdrop,
        { from: li, to: visibleCount },
      );
      const textPng = path.join(tempDir, `s${sceneIndex}_csub${eventIndex}.png`);

      pending.push({
        overlay: { pngPath: textPng, start: stepStart, end: screen.end, animate: true },
        task: sharp(Buffer.from(textSvg)).png().toFile(textPng).then(() => {}),
      });

      if (backdrop && !preview) {
        const subtitleY = computeCustomSubtitleY(subtitles, resolution, canvasHeight);
        const maskPath = path.join(tempDir, `s${sceneIndex}_cmask${eventIndex}.png`);

        pending.push({
          overlay: { start: stepStart, end: stepEnd, blurMaskPath: maskPath },
          task: generateBlurMask(
            screen, visibleCount, canvasWidth, canvasHeight,
            resolution.width, resolution.height, subtitleY,
            widthPercent, backdrop, maskPath,
          ),
        });
      }

      eventIndex++;
    }
  }

  await Promise.all(pending.map(p => p.task));

  return pending.map(p => p.overlay);
}

export function computeCustomSubtitleY(
  subtitles: SubtitlesConfig,
  resolution: { width: number; height: number },
  canvasHeightOverride?: number,
): number {
  let canvasHeight: number;
  if (canvasHeightOverride !== undefined) {
    canvasHeight = canvasHeightOverride;
  } else {
    canvasHeight = computeCustomCanvasHeight(subtitles);
  }
  const posY = subtitles.position?.y ?? 85;
  return Math.round((resolution.height * posY) / 100 - canvasHeight / 2);
}

export function computeCustomCanvasHeight(subtitles: SubtitlesConfig): number {
  const baseFontSize = subtitles.style?.fontSize ?? 80;
  const screens = groupWordsIntoScreens(subtitles.words, subtitles.style);

  if (screens.length === 0) {
    const maxFont = subtitles.words.reduce(
      (mx, w) => Math.max(mx, w.style?.fontSize ?? baseFontSize), baseFontSize,
    );
    return Math.round(maxFont * 5);
  }

  const spacingFactor = 0.75;
  const maxFontInAny = screens.reduce(
    (mx, s) => Math.max(mx, ...s.lines.map((l) => l.fontSize)), 0,
  );
  const maxBlockHeight = screens.reduce((mx, s) => {
    let h = s.lines[0]!.fontSize * 0.8;
    for (let i = 1; i < s.lines.length; i++) {
      h += Math.max(s.lines[i - 1]!.fontSize, s.lines[i]!.fontSize) * spacingFactor;
    }
    h += s.lines[s.lines.length - 1]!.fontSize * 0.15;
    return Math.max(mx, h);
  }, 0);

  return Math.round(Math.max(maxBlockHeight * 2.5, maxFontInAny * 5));
}
