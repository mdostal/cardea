// Character format schema, byte-level image validation and folder validator (s9-character-format, D65-D67).
// Cardea defines the character format and checks every character against it; it makes no art.
// Image parsing checks magic bytes, file size and pixel dimensions without rendering SVG or HTML.
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { SCREENING_CAPS, stripControl } from '../screening/config.js';

/** Current version of the character folder format. */
export const CHARACTER_FORMAT_VERSION = 1;

/** All conversation states a character may provide an image for. */
export const CHARACTER_STATES = [
  'idle',
  'listening',
  'thinking',
  'speaking',
  'pleased',
  'sorry',
  'confused',
  'goodbye',
] as const;

export type CharacterState = (typeof CHARACTER_STATES)[number];

/** Optional states; any state omitted from `states` falls back to `idle`. */
export const OPTIONAL_CHARACTER_STATES = [
  'listening',
  'thinking',
  'speaking',
  'pleased',
  'sorry',
  'confused',
  'goodbye',
] as const;

export type OptionalCharacterState = (typeof OPTIONAL_CHARACTER_STATES)[number];

/** Maximum size of `character.yaml` in bytes (64 KiB). */
export const CHARACTER_MANIFEST_MAX_BYTES = 64 * 1024;

/** Maximum size of any character image in bytes (10 MiB). */
export const CHARACTER_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/** Maximum width or height of any character image in pixels. */
export const CHARACTER_IMAGE_MAX_DIMENSION = 4096;

/** Neutral fallback background colour when neither backgrounds nor palette.background is set. */
export const CHARACTER_DEFAULT_BACKGROUND = '#1e242b';

/** Character persona text caps, aligned with `SCREENING_CAPS`. */
export const CHARACTER_CAPS = Object.freeze({
  name: SCREENING_CAPS.receptionistName,
  role: SCREENING_CAPS.personaRole,
  tone: SCREENING_CAPS.personaTone,
  bio: SCREENING_CAPS.personaBio,
  sampleLines: SCREENING_CAPS.lines,
  sampleLine: SCREENING_CAPS.line,
  boundaries: SCREENING_CAPS.lines,
  boundary: SCREENING_CAPS.line,
  voiceField: 80,
  voiceInstructions: 300,
  backgrounds: 16,
});

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const BACKGROUND_KEY = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const operatorText = (max: number) =>
  z
    .string()
    .transform(stripControl)
    .pipe(z.string().min(1, 'must not be empty').max(max, `at most ${max} characters`));

const hexColor = z.string().regex(HEX_COLOR, 'must be a hex colour like #1e242b');

const relativeFilePath = z
  .string()
  .min(1, 'path must not be empty')
  .max(256, 'path is too long')
  .refine((p) => !p.includes('\0'), 'path must not contain null bytes')
  .refine((p) => !p.includes('\\'), 'path must use forward slashes');

const backgroundValue = z.union([hexColor, relativeFilePath]);

const CharacterStatesSchema = z.strictObject({
  idle: relativeFilePath,
  listening: relativeFilePath.optional(),
  thinking: relativeFilePath.optional(),
  speaking: relativeFilePath.optional(),
  pleased: relativeFilePath.optional(),
  sorry: relativeFilePath.optional(),
  confused: relativeFilePath.optional(),
  goodbye: relativeFilePath.optional(),
});

const CharacterPaletteSchema = z.strictObject({
  background: hexColor.optional(),
  foreground: hexColor.optional(),
  primary: hexColor.optional(),
  accent: hexColor.optional(),
});

const CharacterVoiceSchema = z.strictObject({
  provider: operatorText(CHARACTER_CAPS.voiceField).optional(),
  model: operatorText(CHARACTER_CAPS.voiceField).optional(),
  voice: operatorText(CHARACTER_CAPS.voiceField).optional(),
  instructions: operatorText(CHARACTER_CAPS.voiceInstructions).optional(),
});

export const CharacterPersonaSchema = z.strictObject({
  role: operatorText(CHARACTER_CAPS.role).optional(),
  tone: operatorText(CHARACTER_CAPS.tone).optional(),
  bio: operatorText(CHARACTER_CAPS.bio).optional(),
  sample_lines: z
    .array(operatorText(CHARACTER_CAPS.sampleLine))
    .max(CHARACTER_CAPS.sampleLines, `at most ${CHARACTER_CAPS.sampleLines} sample_lines`)
    .optional(),
  boundaries: z
    .array(operatorText(CHARACTER_CAPS.boundary))
    .max(CHARACTER_CAPS.boundaries, `at most ${CHARACTER_CAPS.boundaries} boundaries`)
    .optional(),
});

export const CharacterManifestSchema = z.strictObject({
  format_version: z.literal(CHARACTER_FORMAT_VERSION),
  name: operatorText(CHARACTER_CAPS.name),
  states: CharacterStatesSchema,
  expressions: z.array(relativeFilePath).max(32).optional(),
  backgrounds: z
    .record(
      z.string().regex(BACKGROUND_KEY, 'background key must be lowercase letters, digits, _ or -'),
      backgroundValue,
    )
    .refine(
      (bg) => Object.keys(bg).length <= CHARACTER_CAPS.backgrounds,
      `at most ${CHARACTER_CAPS.backgrounds} backgrounds`,
    )
    .optional(),
  palette: CharacterPaletteSchema.optional(),
  voice: CharacterVoiceSchema.optional(),
  persona: CharacterPersonaSchema.optional(),
});

export type CharacterManifest = z.infer<typeof CharacterManifestSchema>;
export type CharacterPersona = z.infer<typeof CharacterPersonaSchema>;
export type CharacterVoice = z.infer<typeof CharacterVoiceSchema>;
export type CharacterPalette = z.infer<typeof CharacterPaletteSchema>;

export type SupportedImageFormat = 'png' | 'jpeg' | 'webp';

export interface ValidatedImage {
  id: string;
  /** Relative path as declared in `character.yaml`. */
  path: string;
  format: SupportedImageFormat;
  width: number;
  height: number;
  bytes: number;
}

export interface CharacterValidationIssue {
  /** File path or manifest field where the problem was found. */
  file: string;
  message: string;
}

export type CharacterValidationResult =
  | {
      ok: true;
      manifest: CharacterManifest;
      /** States omitted from `states` that will fall back to `idle`. */
      fallbacks: OptionalCharacterState[];
      /** All validated image files referenced by the manifest. */
      images: ValidatedImage[];
      /** Resolved default background (image path or hex colour). */
      defaultBackground: string;
    }
  | {
      ok: false;
      errors: CharacterValidationIssue[];
    };

/** Returns true if `value` is a `#rgb` or `#rrggbb` hex colour rather than an image path. */
export function isHexColor(value: string): boolean {
  return HEX_COLOR.test(value);
}

/** Resolves the image path for `state`, falling back to `idle` when that state is not provided. */
export function resolveStateImage(manifest: CharacterManifest, state: CharacterState): string {
  return manifest.states[state] ?? manifest.states.idle;
}

/** Resolves a background (image path or hex colour), falling back to palette.background or neutral. */
export function resolveBackground(manifest: CharacterManifest, name = 'default'): string {
  return (
    manifest.backgrounds?.[name] ??
    manifest.backgrounds?.default ??
    manifest.palette?.background ??
    CHARACTER_DEFAULT_BACKGROUND
  );
}

/** Lists the optional states not provided by `manifest` that will fall back to `idle`. */
export function fallbackStatesOf(manifest: CharacterManifest): OptionalCharacterState[] {
  return OPTIONAL_CHARACTER_STATES.filter((state) => manifest.states[state] === undefined);
}

/**
 * Inspects raw image bytes for PNG, JPEG or WebP magic headers and pixel dimensions.
 * Refuses SVG, HTML, unknown formats, oversized buffers and out-of-range dimensions.
 */
export function inspectImageBytes(
  bytes: Buffer,
  fileLabel: string,
):
  | { ok: true; format: SupportedImageFormat; width: number; height: number; bytes: number }
  | { ok: false; issue: CharacterValidationIssue } {
  if (bytes.length === 0) {
    return { ok: false, issue: { file: fileLabel, message: 'image file is empty' } };
  }
  if (bytes.length > CHARACTER_IMAGE_MAX_BYTES) {
    return {
      ok: false,
      issue: {
        file: fileLabel,
        message: `image exceeds maximum size of ${CHARACTER_IMAGE_MAX_BYTES} bytes (${bytes.length} bytes)`,
      },
    };
  }

  const parsed = parsePng(bytes) ?? parseJpeg(bytes) ?? parseWebp(bytes);
  if (!parsed) {
    return {
      ok: false,
      issue: {
        file: fileLabel,
        message: 'unsupported image format; only PNG, JPEG and WebP are allowed (SVG and HTML are refused)',
      },
    };
  }

  if (
    parsed.width < 1 ||
    parsed.height < 1 ||
    parsed.width > CHARACTER_IMAGE_MAX_DIMENSION ||
    parsed.height > CHARACTER_IMAGE_MAX_DIMENSION
  ) {
    return {
      ok: false,
      issue: {
        file: fileLabel,
        message: `image dimensions ${parsed.width}x${parsed.height} exceed maximum ${CHARACTER_IMAGE_MAX_DIMENSION}x${CHARACTER_IMAGE_MAX_DIMENSION}`,
      },
    };
  }

  return { ok: true, format: parsed.format, width: parsed.width, height: parsed.height, bytes: bytes.length };
}

function parsePng(buf: Buffer): { format: 'png'; width: number; height: number } | null {
  if (buf.length < 24) return null;
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47 ||
    buf[4] !== 0x0d ||
    buf[5] !== 0x0a ||
    buf[6] !== 0x1a ||
    buf[7] !== 0x0a
  ) {
    return null;
  }
  // IHDR chunk type at offset 12..15
  if (buf[12] !== 0x49 || buf[13] !== 0x48 || buf[14] !== 0x44 || buf[15] !== 0x52) {
    return null;
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { format: 'png', width, height };
}

function parseJpeg(buf: Buffer): { format: 'jpeg'; width: number; height: number } | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) return null;
    // Skip fill bytes
    while (offset < buf.length && buf[offset] === 0xff) offset += 1;
    if (offset >= buf.length) return null;
    const marker = buf[offset];
    if (marker === undefined) return null;
    offset += 1;
    // Standalone markers without length
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > buf.length) return null;
    const segmentLength = buf.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buf.length) return null;
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (offset + 7 > buf.length) return null;
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      return { format: 'jpeg', width, height };
    }
    offset += segmentLength;
  }
  return null;
}

function parseWebp(buf: Buffer): { format: 'webp'; width: number; height: number } | null {
  if (buf.length < 30) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') {
    // Lossy VP8: frame header starts at byte 20; bytes 23..25 are 0x9D 0x01 0x2A
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { format: 'webp', width, height };
  }
  if (chunk === 'VP8L') {
    // Lossless VP8L: signature byte 0x2F at byte 20; 14-bit width-1 and 14-bit height-1 packed at 21..24
    if (buf[20] !== 0x2f) return null;
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { format: 'webp', width, height };
  }
  if (chunk === 'VP8X') {
    // Extended VP8X: 24-bit width-1 at 24..26, 24-bit height-1 at 27..29
    const width = 1 + ((buf[24] ?? 0) | ((buf[25] ?? 0) << 8) | ((buf[26] ?? 0) << 16));
    const height = 1 + ((buf[27] ?? 0) | ((buf[28] ?? 0) << 8) | ((buf[29] ?? 0) << 16));
    return { format: 'webp', width, height };
  }
  return null;
}

/**
 * Resolves `relPath` inside `realRoot`, refusing absolute paths, `..` traversal and symlinks that escape `realRoot`.
 */
export function resolveContainedFile(
  realRoot: string,
  relPath: string,
): { ok: true; fullPath: string } | { ok: false; issue: CharacterValidationIssue } {
  if (isAbsolute(relPath) || relPath.includes('\0') || relPath.includes('\\')) {
    return { ok: false, issue: { file: relPath, message: 'path must stay inside the character folder' } };
  }
  const segments = relPath.split('/');
  if (segments.some((s) => s === '..' || s === '')) {
    return { ok: false, issue: { file: relPath, message: 'path must stay inside the character folder' } };
  }
  const candidate = resolve(realRoot, relPath);
  const rel = relative(realRoot, candidate);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    return { ok: false, issue: { file: relPath, message: 'path must stay inside the character folder' } };
  }
  let realCandidate: string;
  try {
    realCandidate = realpathSync(candidate);
  } catch {
    return { ok: false, issue: { file: relPath, message: 'file does not exist' } };
  }
  const realRel = relative(realRoot, realCandidate);
  if (realRel === '' || realRel.startsWith('..') || isAbsolute(realRel)) {
    return { ok: false, issue: { file: relPath, message: 'path escapes the character folder' } };
  }
  const stat = lstatSync(realCandidate);
  if (!stat.isFile()) {
    return { ok: false, issue: { file: relPath, message: 'path is not a regular file' } };
  }
  return { ok: true, fullPath: realCandidate };
}

/** Validates a character folder on disk: `character.yaml` schema, path containment and image bytes. */
export function validateCharacterFolder(
  folder: string,
  onImage?: (id: string, bytes: Buffer) => void,
): CharacterValidationResult {
  let realRoot: string;
  try {
    realRoot = realpathSync(folder);
  } catch {
    return { ok: false, errors: [{ file: folder, message: 'character folder does not exist' }] };
  }
  if (!lstatSync(realRoot).isDirectory()) {
    return { ok: false, errors: [{ file: folder, message: 'character path is not a directory' }] };
  }

  const manifestFile = resolveContainedFile(realRoot, 'character.yaml');
  if (!manifestFile.ok) {
    return { ok: false, errors: [{ file: 'character.yaml', message: manifestFile.issue.message }] };
  }

  const manifestStat = lstatSync(manifestFile.fullPath);
  if (manifestStat.size > CHARACTER_MANIFEST_MAX_BYTES) {
    return {
      ok: false,
      errors: [
        { file: 'character.yaml', message: `manifest exceeds maximum size of ${CHARACTER_MANIFEST_MAX_BYTES} bytes` },
      ],
    };
  }

  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(manifestFile.fullPath, 'utf8'));
  } catch (err) {
    return {
      ok: false,
      errors: [
        { file: 'character.yaml', message: `invalid YAML: ${err instanceof Error ? err.message : String(err)}` },
      ],
    };
  }

  const parsed = CharacterManifestSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => ({
        file: issue.path.length > 0 ? `character.yaml:${issue.path.join('.')}` : 'character.yaml',
        message: issue.message,
      })),
    };
  }

  const manifest = parsed.data;
  const errors: CharacterValidationIssue[] = [];
  const images: ValidatedImage[] = [];
  const seenPaths = new Set<string>();

  const imagePaths: string[] = [...(manifest.expressions ?? [])];
  for (const state of CHARACTER_STATES) {
    const p = manifest.states[state];
    if (p !== undefined) imagePaths.push(p);
  }
  if (manifest.backgrounds) {
    for (const bg of Object.values(manifest.backgrounds)) {
      if (!isHexColor(bg)) imagePaths.push(bg);
    }
  }

  for (const relPath of imagePaths) {
    if (seenPaths.has(relPath)) continue;
    seenPaths.add(relPath);

    const contained = resolveContainedFile(realRoot, relPath);
    if (!contained.ok) {
      errors.push(contained.issue);
      continue;
    }

    const stat = lstatSync(contained.fullPath);
    if (stat.size > CHARACTER_IMAGE_MAX_BYTES) {
      errors.push({
        file: relPath,
        message: `image exceeds maximum size of ${CHARACTER_IMAGE_MAX_BYTES} bytes (${stat.size} bytes)`,
      });
      continue;
    }

    // Read only up to the limit; size was already checked above.
    const fd = openSync(contained.fullPath, 'r');
    let buf: Buffer;
    try {
      buf = Buffer.alloc(stat.size);
      if (stat.size > 0) {
        readSync(fd, buf, 0, stat.size, 0);
      }
    } finally {
      closeSync(fd);
    }

    const inspected = inspectImageBytes(buf, relPath);
    if (!inspected.ok) {
      errors.push(inspected.issue);
      continue;
    }

    const id = createHash('sha256').update(relPath).update('\0').update(buf).digest('hex');
    onImage?.(id, buf);
    images.push({
      id,
      path: relPath,
      format: inspected.format,
      width: inspected.width,
      height: inspected.height,
      bytes: inspected.bytes,
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    manifest,
    fallbacks: fallbackStatesOf(manifest),
    images,
    defaultBackground: resolveBackground(manifest),
  };
}
