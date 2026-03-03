import { z } from 'zod';

const TimeValueSchema = z.union([z.number(), z.string()]);

const CropOffsetObjectSchema = z.object({
  x: z.number().min(0).max(100).default(50),
  y: z.number().min(0).max(100).default(50),
});

const CropOffsetSchema = z.union([
  CropOffsetObjectSchema,
  z.string().transform((s) => {
    const [x, y] = s.split(',').map((v) => parseFloat(v.trim()));
    return { x: x ?? 50, y: y ?? 50 };
  }),
]);

const MediaPartObjectSchema = z.object({
  start: TimeValueSchema.optional(),
  end: TimeValueSchema.optional(),
  crop: CropOffsetSchema.optional(),
});

function parsePartString(raw: string): { start?: string; end?: string; crop?: { x: number; y: number } } {
  const s = raw.replace(/\s/g, '');
  const colonParts = s.split(':');
  const timePart = colonParts[0]!;
  const params = colonParts.slice(1);

  let start: string | undefined;
  let end: string | undefined;

  if (timePart.includes('-')) {
    const dashIdx = timePart.indexOf('-', timePart.startsWith('-') ? 1 : 0);
    start = timePart.substring(0, dashIdx) || undefined;
    end = timePart.substring(dashIdx + 1) || undefined;
  } else if (timePart) {
    start = timePart;
  }

  let crop: { x: number; y: number } | undefined;
  for (const p of params) {
    if (p.startsWith('c')) {
      const [cx, cy] = p.substring(1).split(',').map((v) => parseFloat(v));
      crop = { x: cx ?? 50, y: cy ?? 50 };
    }
  }

  return { start, end, crop };
}

const MediaPartsSchema = z.union([
  z.array(MediaPartObjectSchema).min(1),
  z.string().transform((raw) => {
    return raw.split(';').map((segment) => parsePartString(segment.trim())).filter((p) => p.start !== undefined || p.end !== undefined);
  }),
]);

const MediaConfigObjectSchema = z.object({
  file: z.string().min(1),
  crop: CropOffsetSchema.optional(),
  parts: MediaPartsSchema.optional(),
});

const MediaConfigSchema = z.union([
  z.string().min(1),
  MediaConfigObjectSchema,
]);

// --- Subtitles ---

const ShadowConfigSchema = z.object({
  color: z.string().default('rgba(0,0,0,0.75)'),
  blur: z.number().min(0).optional(),
  offsetX: z.number().default(0),
  offsetY: z.number().optional(),
});

const GlowConfigSchema = z.object({
  color: z.string().default('rgba(255,255,255,0.35)'),
  blur: z.number().min(0).optional(),
});

const BackdropConfigSchema = z.object({
  color: z.string().default('rgba(0,0,0,0.4)'),
  blur: z.number().min(0).optional(),
  padding: z.number().min(0).optional(),
});

const SubtitleStyleSchema = z.object({
  fontFamily: z.union([z.string(), z.array(z.string()).min(1)]).optional(),
  fontSize: z.number().positive().optional(),
  fontColor: z.string().optional(),
  outlineColor: z.string().optional(),
  outlineWidth: z.number().min(0).optional(),
  bold: z.boolean().optional(),
  shadow: z.union([ShadowConfigSchema, z.literal(false)]).optional(),
  glow: z.union([GlowConfigSchema, z.literal(false)]).optional(),
  backdrop: z.union([BackdropConfigSchema, z.literal(false)]).optional(),
});

const SubtitleWordSchema = z.object({
  word: z.string(),
  start: z.number(),
  end: z.number(),
  line: z.number().int().positive().optional(),
  screen: z.number().int().positive().optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  style: SubtitleStyleSchema.optional(),
});

const SubtitlePositionSchema = z.union([
  z.object({
    x: z.number().min(0).max(100).default(50),
    y: z.number().min(0).max(100).default(85),
  }),
  z.string().transform((s) => {
    const [x, y] = s.split(',').map((v) => parseFloat(v.trim()));
    return { x: x ?? 50, y: y ?? 85 };
  }),
]);

const SubtitlesConfigSchema = z.object({
  preset: z.enum(['basic', 'custom']).default('basic'),
  position: SubtitlePositionSchema.optional(),
  width: z.number().min(1).max(100).default(60),
  revealWords: z.number().int().positive().default(10),
  revealLines: z.number().int().positive().default(1),
  maxWords: z.number().int().positive().default(2),
  style: SubtitleStyleSchema.optional(),
  words: z.array(SubtitleWordSchema).default([]),
});

// --- Scenes ---

const BaseSceneSchema = z.object({
  duration: z.number().positive().optional(),
  audios: z.array(MediaConfigSchema).optional(),
  subtitles: SubtitlesConfigSchema.optional(),
  whisperHint: z.boolean().default(true),
});

export const FullPrimarySceneSchema = BaseSceneSchema.extend({
  layout: z.literal('full-primary'),
  primary: MediaConfigSchema,
});

export const FullSecondarySceneSchema = BaseSceneSchema.extend({
  layout: z.literal('full-secondary'),
  secondary: MediaConfigSchema,
  audios: z.array(MediaConfigSchema).min(1),
});

export const SplitSceneSchema = BaseSceneSchema.extend({
  layout: z.literal('split'),
  primary: MediaConfigSchema,
  secondary: MediaConfigSchema,
  primaryPercentage: z.number().min(1).max(99),
});

export const PiPSceneSchema = BaseSceneSchema.extend({
  layout: z.literal('picture-in-picture'),
  primary: MediaConfigSchema,
  secondary: MediaConfigSchema,
  pipConfig: z.object({
    width: z.union([z.string(), z.number()]),
    bottom: z.union([z.string(), z.number()]).optional(),
    left: z.union([z.string(), z.number()]).optional(),
    right: z.union([z.string(), z.number()]).optional(),
    border: z.object({
      width: z.number().int().positive(),
      color: z.string().default('#ffffff'),
    }).optional(),
  }),
});

export const SceneSchema = z.discriminatedUnion('layout', [
  FullPrimarySceneSchema,
  FullSecondarySceneSchema,
  SplitSceneSchema,
  PiPSceneSchema,
]);

export const ProjectConfigSchema = z.object({
  basePath: z.string().min(1),
  outputName: z.string().default('output.mp4'),
  resolution: z.object({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  scenes: z.array(SceneSchema).min(1),
});

// --- Types ---

export type SubtitleMode = 'off' | 'auto' | 'force';

export type MediaPart = z.infer<typeof MediaPartObjectSchema>;
export type CropOffset = z.infer<typeof CropOffsetSchema>;
export type MediaConfigInput = z.infer<typeof MediaConfigSchema>;
export type ShadowConfig = z.infer<typeof ShadowConfigSchema>;
export type GlowConfig = z.infer<typeof GlowConfigSchema>;
export type BackdropConfig = z.infer<typeof BackdropConfigSchema>;
export type SubtitleStyle = z.infer<typeof SubtitleStyleSchema>;
export type SubtitleAlign = 'left' | 'center' | 'right';
export type SubtitleWord = z.infer<typeof SubtitleWordSchema>;
export type SubtitlesConfig = z.infer<typeof SubtitlesConfigSchema>;
export type FullPrimaryScene = z.infer<typeof FullPrimarySceneSchema>;
export type FullSecondaryScene = z.infer<typeof FullSecondarySceneSchema>;
export type SplitScene = z.infer<typeof SplitSceneSchema>;
export type PiPScene = z.infer<typeof PiPSceneSchema>;
export type Scene = z.infer<typeof SceneSchema>;
export type ProjectConfig = z.infer<typeof ProjectConfigSchema>;

export interface ResolvedMediaConfig {
  file: string;
  crop?: CropOffset;
  parts?: MediaPart[];
}

export function normalizeMediaConfig(value: MediaConfigInput): ResolvedMediaConfig {
  if (typeof value === 'string') {
    return { file: value };
  }

  let crop = value.crop;
  if (!crop && value.parts && value.parts.length > 0) {
    const firstWithCrop = value.parts.find((p) => p.crop);
    if (firstWithCrop?.crop) {
      crop = firstWithCrop.crop;
    }
  }

  return { file: value.file, crop, parts: value.parts };
}
