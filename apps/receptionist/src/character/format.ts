// Character format schema, byte-level image validation and folder validator (s9-character-format, D65-D67).
// Cardea defines the character format and checks every character against it; it makes no art.
// Image parsing checks magic bytes, file size and pixel dimensions without rendering SVG or HTML.
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { CHATTINESS, type CharacterManner } from '../contracts/screening.js';
import { SCREENING_CAPS, stripControl } from '../screening/config.js';
import { AUTOMATED_LINE_RULE, saysAutomated } from './automated-line.js';
import { hasPictureFace, PICTURE_FACE_DIR, readPictureFace } from './live-face/picture-payload.js';
import { readManner } from './manner.js';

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

/** Standard Rhubarb-compatible viseme mouth shapes (A–F plus G, H, X) for layered 2D art (D70). */
export const MOUTH_SHAPES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'X'] as const;
export type MouthShape = (typeof MOUTH_SHAPES)[number];

/** Supported 3D model formats for open-character packages (D70). */
export const CHARACTER_MODEL_FORMATS = ['gltf', 'glb', 'vrm'] as const;
export type SupportedModelFormat = (typeof CHARACTER_MODEL_FORMATS)[number];

/** Maximum size of a single wiki page in bytes (64 KiB). */
export const CHARACTER_WIKI_MAX_BYTES = 64 * 1024;

/** Maximum number of wiki pages per character package. */
export const CHARACTER_WIKI_MAX_PAGES = 16;

/** Maximum size of a single 3D model file in bytes (50 MiB). */
export const CHARACTER_MODEL_MAX_BYTES = 50 * 1024 * 1024;

/** Maximum number of 3D model files per character package. */
export const CHARACTER_MODEL_MAX_COUNT = 4;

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
  look: 500,
  tagline: 160,
  pronouns: 40,
  wikiTitle: 120,
  /** Live-agent manner notes from Flayr's pack (PANT-2871): greeting, decline, handoff. */
  mannerNote: 500,
  automatedLine: 300,
  licenceHolder: 120,
  consentRef: 200,
});

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const BACKGROUND_KEY = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const WIKI_SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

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

export const CharacterVoiceSchema = z.strictObject({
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
  /** The character's manner: how much it chats (PANT-2720). The receptionist's own `chattiness` wins. */
  chattiness: z.enum(CHATTINESS, { error: () => 'chattiness must be brief, normal or chatty' }).optional(),
  /** Live-agent manner notes (PANT-2871): style only, rendered as operator text below the fixed rules. */
  greeting: operatorText(CHARACTER_CAPS.mannerNote).optional(),
  decline: operatorText(CHARACTER_CAPS.mannerNote).optional(),
  handoff: operatorText(CHARACTER_CAPS.mannerNote).optional(),
  /** The answer to a sincere "are you a person?"; refused unless it says it is automated (D52). */
  automated_line: operatorText(CHARACTER_CAPS.automatedLine).refine(saysAutomated, AUTOMATED_LINE_RULE).optional(),
});

/** Who holds the rights to the character and whether it may be used as a live agent (PANT-2894). */
export const CharacterLicenceSchema = z.strictObject({
  holder: operatorText(CHARACTER_CAPS.licenceHolder),
  live_agent_use: z.boolean({ error: () => 'live_agent_use must be true or false' }),
});

/** Whether the character is a real person's likeness, and the reference to that person's consent (PANT-2894). */
export const CharacterLikenessSchema = z.strictObject({
  real_person: z.boolean({ error: () => 'real_person must be true or false' }),
  consent_ref: operatorText(CHARACTER_CAPS.consentRef).optional(),
});

export const CharacterSheetSchema = z.strictObject({
  /** Always adult (D70). */
  age: z.literal('adult'),
  /** Always labeled as AI (D70). */
  ai_labeled: z.literal(true),
  look: operatorText(CHARACTER_CAPS.look).optional(),
  tagline: operatorText(CHARACTER_CAPS.tagline).optional(),
  pronouns: operatorText(CHARACTER_CAPS.pronouns).optional(),
  licence: CharacterLicenceSchema.optional(),
  likeness: CharacterLikenessSchema.optional(),
});

export const CharacterWikiPageSchema = z.strictObject({
  slug: z.string().regex(WIKI_SLUG, 'wiki slug must be lowercase letters, digits, _ or -'),
  title: operatorText(CHARACTER_CAPS.wikiTitle),
  path: relativeFilePath,
});

export const CharacterLayersSchema = z.strictObject({
  body: relativeFilePath,
  eyes: z
    .strictObject({
      open: relativeFilePath,
      closed: relativeFilePath.optional(),
      wide: relativeFilePath.optional(),
      squint: relativeFilePath.optional(),
    })
    .optional(),
  brows: z
    .strictObject({
      neutral: relativeFilePath,
      raised: relativeFilePath.optional(),
      furrowed: relativeFilePath.optional(),
    })
    .optional(),
  mouth: z
    .strictObject({
      A: relativeFilePath.optional(),
      B: relativeFilePath.optional(),
      C: relativeFilePath.optional(),
      D: relativeFilePath.optional(),
      E: relativeFilePath.optional(),
      F: relativeFilePath.optional(),
      G: relativeFilePath.optional(),
      H: relativeFilePath.optional(),
      X: relativeFilePath.optional(),
    })
    .optional(),
});

export const CharacterModelEntrySchema = z.strictObject({
  format: z.enum(CHARACTER_MODEL_FORMATS),
  path: relativeFilePath,
});

export const CharacterManifestSchema = z.strictObject({
  format_version: z.literal(CHARACTER_FORMAT_VERSION),
  name: operatorText(CHARACTER_CAPS.name),
  sheet: CharacterSheetSchema.optional(),
  wiki: z
    .array(CharacterWikiPageSchema)
    .max(CHARACTER_WIKI_MAX_PAGES, `at most ${CHARACTER_WIKI_MAX_PAGES} wiki pages`)
    .optional(),
  states: CharacterStatesSchema,
  expressions: z.array(relativeFilePath).max(32).optional(),
  layers: CharacterLayersSchema.optional(),
  models: z
    .array(CharacterModelEntrySchema)
    .max(CHARACTER_MODEL_MAX_COUNT, `at most ${CHARACTER_MODEL_MAX_COUNT} 3D models`)
    .optional(),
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
export type CharacterSheet = z.infer<typeof CharacterSheetSchema>;
export type CharacterLicence = z.infer<typeof CharacterLicenceSchema>;
export type CharacterLikeness = z.infer<typeof CharacterLikenessSchema>;
export type CharacterWikiPage = z.infer<typeof CharacterWikiPageSchema>;
export type CharacterLayers = z.infer<typeof CharacterLayersSchema>;
export type CharacterModelEntry = z.infer<typeof CharacterModelEntrySchema>;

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

export interface ValidatedWikiPage {
  slug: string;
  title: string;
  path: string;
  bytes: number;
  sha256: string;
}

export interface ValidatedModel {
  id: string;
  format: SupportedModelFormat;
  path: string;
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
      /** All validated image files referenced by the manifest (states, expressions, backgrounds, 2D layers). */
      images: ValidatedImage[];
      /** All validated wiki pages referenced by the manifest. */
      wiki: ValidatedWikiPage[];
      /** All validated 3D models referenced by the manifest. */
      models: ValidatedModel[];
      /** The picture face's files, from `picture-face/` beside `character.yaml` (PANT-4773). */
      pictureFace?: { files: string[]; bytes: number };
      /** Resolved default background (image path or hex colour). */
      defaultBackground: string;
      /** The parts of its manner, from `manner.json` beside `character.yaml` (PANT-3656). */
      manner?: CharacterManner;
    }
  | {
      ok: false;
      errors: CharacterValidationIssue[];
    };

/**
 * Reasons a valid character may not be placed on a receptionist (PANT-2894): a real person's likeness
 * without `consent_ref`, or a licence that does not allow live-agent use. Empty when it may be placed.
 */
export function placementRefusals(manifest: CharacterManifest): CharacterValidationIssue[] {
  const refusals: CharacterValidationIssue[] = [];
  const { likeness, licence } = manifest.sheet ?? {};
  if (likeness?.real_person && !likeness.consent_ref) {
    refusals.push({
      file: 'character.yaml:sheet.likeness.consent_ref',
      message: "a real person's likeness needs consent_ref before it can be placed on a receptionist",
    });
  }
  if (licence && !licence.live_agent_use) {
    refusals.push({
      file: 'character.yaml:sheet.licence.live_agent_use',
      message: 'the licence does not allow live-agent use, so it cannot be placed on a receptionist',
    });
  }
  return refusals;
}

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

/**
 * Inspects raw wiki page bytes: non-empty UTF-8 text within `CHARACTER_WIKI_MAX_BYTES`, refusing binary/null bytes.
 */
export function inspectWikiBytes(
  bytes: Buffer,
  fileLabel: string,
): { ok: true; bytes: number; sha256: string } | { ok: false; issue: CharacterValidationIssue } {
  if (bytes.length === 0) {
    return { ok: false, issue: { file: fileLabel, message: 'wiki page is empty' } };
  }
  if (bytes.length > CHARACTER_WIKI_MAX_BYTES) {
    return {
      ok: false,
      issue: {
        file: fileLabel,
        message: `wiki page exceeds maximum size of ${CHARACTER_WIKI_MAX_BYTES} bytes (${bytes.length} bytes)`,
      },
    };
  }
  if (bytes.includes(0)) {
    return { ok: false, issue: { file: fileLabel, message: 'wiki page must be plain UTF-8 text' } };
  }
  const text = bytes.toString('utf8');
  if (text.trim().length === 0) {
    return { ok: false, issue: { file: fileLabel, message: 'wiki page must not be blank' } };
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { ok: true, bytes: bytes.length, sha256 };
}

/**
 * Inspects raw 3D model bytes for glTF 2.0 JSON (`gltf`) or glTF 2.0 binary (`glb` / `vrm`).
 */
export function inspectModelBytes(
  bytes: Buffer,
  format: SupportedModelFormat,
  fileLabel: string,
): { ok: true; format: SupportedModelFormat; bytes: number } | { ok: false; issue: CharacterValidationIssue } {
  if (bytes.length === 0) {
    return { ok: false, issue: { file: fileLabel, message: '3D model file is empty' } };
  }
  if (bytes.length > CHARACTER_MODEL_MAX_BYTES) {
    return {
      ok: false,
      issue: {
        file: fileLabel,
        message: `3D model exceeds maximum size of ${CHARACTER_MODEL_MAX_BYTES} bytes (${bytes.length} bytes)`,
      },
    };
  }
  if (format === 'glb' || format === 'vrm') {
    // glTF 2.0 binary container header: magic "glTF" (0x46546C67), version 2, uint32 total length
    if (
      bytes.length < 12 ||
      bytes[0] !== 0x67 ||
      bytes[1] !== 0x6c ||
      bytes[2] !== 0x54 ||
      bytes[3] !== 0x46 ||
      bytes.readUInt32LE(4) !== 2
    ) {
      return {
        ok: false,
        issue: {
          file: fileLabel,
          message: `invalid ${format.toUpperCase()} binary header; expected glTF 2.0 container`,
        },
      };
    }
    const declaredLength = bytes.readUInt32LE(8);
    if (declaredLength < 12 || declaredLength > bytes.length) {
      return {
        ok: false,
        issue: {
          file: fileLabel,
          message: `invalid ${format.toUpperCase()} declared length (${declaredLength} vs ${bytes.length} bytes)`,
        },
      };
    }
    return { ok: true, format, bytes: bytes.length };
  }
  // glTF JSON
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    return { ok: false, issue: { file: fileLabel, message: 'invalid glTF JSON' } };
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as { asset?: { version?: unknown } }).asset?.version !== 'string' ||
    !(parsed as { asset: { version: string } }).asset.version.startsWith('2.')
  ) {
    return {
      ok: false,
      issue: { file: fileLabel, message: 'invalid glTF JSON; expected asset.version 2.x' },
    };
  }
  return { ok: true, format, bytes: bytes.length };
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

/**
 * Validates a character folder on disk: `character.yaml` schema, path containment, image bytes and `manner.json`.
 * With `keepWithoutManner` a `manner.json` that cannot be used is left out instead of refusing the folder: a
 * character already here keeps its face, tone and voice.
 */
export function validateCharacterFolder(
  folder: string,
  onImage?: (id: string, bytes: Buffer) => void,
  opts: { keepWithoutManner?: boolean } = {},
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
  const wiki: ValidatedWikiPage[] = [];
  const models: ValidatedModel[] = [];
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
  if (manifest.layers) {
    imagePaths.push(manifest.layers.body);
    if (manifest.layers.eyes) {
      for (const p of Object.values(manifest.layers.eyes)) {
        if (p !== undefined) imagePaths.push(p);
      }
    }
    if (manifest.layers.brows) {
      for (const p of Object.values(manifest.layers.brows)) {
        if (p !== undefined) imagePaths.push(p);
      }
    }
    if (manifest.layers.mouth) {
      for (const shape of MOUTH_SHAPES) {
        const p = manifest.layers.mouth[shape];
        if (p !== undefined) imagePaths.push(p);
      }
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

  if (manifest.wiki) {
    const seenSlugs = new Set<string>();
    for (const page of manifest.wiki) {
      if (seenSlugs.has(page.slug)) {
        errors.push({ file: `character.yaml:wiki.${page.slug}`, message: `duplicate wiki slug "${page.slug}"` });
        continue;
      }
      seenSlugs.add(page.slug);
      const contained = resolveContainedFile(realRoot, page.path);
      if (!contained.ok) {
        errors.push(contained.issue);
        continue;
      }
      const stat = lstatSync(contained.fullPath);
      if (stat.size > CHARACTER_WIKI_MAX_BYTES) {
        errors.push({
          file: page.path,
          message: `wiki page exceeds maximum size of ${CHARACTER_WIKI_MAX_BYTES} bytes (${stat.size} bytes)`,
        });
        continue;
      }
      const buf = readFileSync(contained.fullPath);
      const inspected = inspectWikiBytes(buf, page.path);
      if (!inspected.ok) {
        errors.push(inspected.issue);
        continue;
      }
      wiki.push({
        slug: page.slug,
        title: page.title,
        path: page.path,
        bytes: inspected.bytes,
        sha256: inspected.sha256,
      });
    }
  }

  if (manifest.models) {
    const seenModelPaths = new Set<string>();
    for (const entry of manifest.models) {
      if (seenModelPaths.has(entry.path)) continue;
      seenModelPaths.add(entry.path);
      const contained = resolveContainedFile(realRoot, entry.path);
      if (!contained.ok) {
        errors.push(contained.issue);
        continue;
      }
      const stat = lstatSync(contained.fullPath);
      if (stat.size > CHARACTER_MODEL_MAX_BYTES) {
        errors.push({
          file: entry.path,
          message: `3D model exceeds maximum size of ${CHARACTER_MODEL_MAX_BYTES} bytes (${stat.size} bytes)`,
        });
        continue;
      }
      const buf = readFileSync(contained.fullPath);
      const inspected = inspectModelBytes(buf, entry.format, entry.path);
      if (!inspected.ok) {
        errors.push(inspected.issue);
        continue;
      }
      const id = createHash('sha256').update(entry.path).update('\0').update(buf).digest('hex');
      models.push({
        id,
        format: inspected.format,
        path: entry.path,
        bytes: inspected.bytes,
      });
    }
  }

  // Like its manner, a picture face that went bad later does not take the installed character away.
  const drawn = hasPictureFace(realRoot) ? readPictureFace(realRoot) : undefined;
  if (drawn?.ok === false && opts.keepWithoutManner !== true)
    errors.push({ file: PICTURE_FACE_DIR, message: drawn.reason });

  const read = readManner(realRoot);
  if (!read.ok && opts.keepWithoutManner !== true) errors.push(...read.errors);

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    ...(read.ok && read.manner !== undefined ? { manner: read.manner } : {}),
    manifest,
    fallbacks: fallbackStatesOf(manifest),
    images,
    wiki,
    models,
    ...(drawn?.ok ? { pictureFace: { files: drawn.files, bytes: drawn.bytes } } : {}),
    defaultBackground: resolveBackground(manifest),
  };
}
