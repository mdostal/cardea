import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AdapterDescriptor, Secret } from '@cardea/conversation';
import { stringify } from 'yaml';
import { z } from 'zod';
import { saysAutomated } from '../../character/automated-line.js';
import {
  CHARACTER_IMAGE_MAX_DIMENSION,
  CHARACTER_MODEL_MAX_BYTES,
  CHARACTER_MODEL_MAX_COUNT,
  CHARACTER_STATES,
  CHARACTER_WIKI_MAX_BYTES,
  CHARACTER_WIKI_MAX_PAGES,
  type CharacterLayers,
  type CharacterModelEntry,
  type CharacterWikiPage,
  CHARACTER_CAPS as caps,
  inspectImageBytes,
  inspectModelBytes,
  isHexColor,
  MOUTH_SHAPES,
  type MouthShape,
  type SupportedModelFormat,
  validateCharacterFolder,
} from '../../character/format.js';
import { MANNER_CAPS, MANNER_FILE, mannerLine, mannerOf } from '../../character/manner.js';
import { CHARACTER_CAPABILITY, type CharacterAdapter } from '../../contracts/character.js';
import { CHATTINESS, type CharacterManner, type Chattiness } from '../../contracts/screening.js';
import { stripControl } from '../../screening/config.js';
import { withoutHidden } from '../../text/hidden.js';
import { flayrGuide } from '../provider-guides.js';
import { GOOGLE_SPEECH_MODELS } from '../tts/google.js';
import { SPEECH_MODELS } from '../tts/openai.js';
import { readAsset, readFlayr } from './flayr-http.js';

export const FLAYR = 'character.flayr';
export const FLAYR_KEY = 'API_KEY';
export const FLAYR_PICK = 'character_id';
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const wikiSlug = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const words = z.array(z.string()).default([]);
const character = z.object({ id, name: z.string() });
const wikiInputSchema = z.object({
  slug: wikiSlug,
  title: z.string(),
  content: z.string(),
});
const bibleSchema = z.object({
  identity: z.object({
    name: z.string(),
    toneWords: words,
    kind: z.string().optional(),
    oneLiner: z.string().optional(),
    tagline: z.string().optional(),
    pronouns: z.string().optional(),
  }),
  personality: z
    .object({
      traits: words,
      toneWords: words,
      humor: z.string().optional(),
      treatsAudience: z.string().optional(),
      sampleLines: words,
      catchphrases: words,
      boundaries: words,
      bannedPhrases: words,
      // Read leniently: a shape Cardea does not know gives no examples, never a failed import.
      exampleExchanges: z.unknown().optional(),
    })
    .optional(),
  voice: z
    .object({
      source: z.string().optional(),
      gatewayModelId: z.string().optional(),
      gatewayVoice: z.string().optional(),
      instructions: z.string().optional(),
    })
    .optional(),
  look: z.object({ palette: words, styleNotes: z.string().optional(), description: z.string().optional() }).optional(),
  sheet: z
    .object({
      look: z.string().optional(),
      tagline: z.string().optional(),
      pronouns: z.string().optional(),
    })
    .optional(),
  wiki: z.array(wikiInputSchema).optional(),
  // Flayr's live-agent pack (PANT-2871). Read leniently: an unknown chattiness is dropped, not a failed import.
  liveAgent: z
    .object({
      greeting: z.string().optional(),
      decline: z.string().optional(),
      handoff: z.string().optional(),
      chattiness: z.string().optional(),
      automatedLine: z.string().optional(),
    })
    .optional(),
});
const asset = z.object({
  role: z.string(),
  state: z.string().nullish(),
  id: z.unknown().optional(),
  name: z.unknown().optional(),
  width: z.unknown().optional(),
  height: z.unknown().optional(),
  canonical: z.string().nullish(),
  approved: z.boolean(),
  url: z.string().nullable(),
  ipCheck: z.object({ status: z.string() }).nullish(),
  // 3D models (role 'model') carry their format and file facts.
  format: z.string().nullish(),
  bytes: z.number().int().nonnegative().nullish(),
  sha256: z.string().nullish(),
});
const MODEL_FORMATS = new Set<string>(['vrm', 'glb']);

function clean(value: string | undefined, max: number) {
  return withoutHidden(stripControl(value ?? '').replace(/[\p{Zl}\p{Zp}]/gu, ''), 'direction')
    .slice(0, max)
    .trim();
}

export async function listFlayr(key: Secret, base?: string) {
  const result = z
    .object({ characters: z.array(character) })
    .safeParse(await readFlayr(key.reveal(), '?status=all', base));
  if (!result.success) throw new Error('Invalid Flayr character list.');
  return result.data.characters.map(({ id, name }) => ({ id, name: clean(name, caps.name) }));
}

/** The approved hero of an asset list: the canonical hero, or a hero row with no canonical tag. */
function heroOf(assets: z.infer<typeof asset>[]) {
  const approved = assets.filter(
    (a) => a.approved && a.url && a.ipCheck?.status !== 'block' && a.role !== 'background',
  );
  return approved.find((a) => a.canonical === 'hero') ?? approved.find((a) => a.role === 'hero' && !a.canonical);
}

/**
 * A Flayr character's hero still for the picker, as a data URL, or null when it has none. Bytes that are
 * not a PNG, JPEG or WebP image are refused and never handed on.
 */
export async function flayrStill(key: Secret, characterId: string, base?: string): Promise<string | null> {
  const selected = id.safeParse(characterId);
  if (!selected.success) throw new Error('Invalid Flayr character id.');
  const images = z
    .object({ characterId: id, assets: z.array(asset) })
    .safeParse(await readFlayr(key.reveal(), `/${selected.data}/assets`, base));
  if (!images.success || images.data.characterId !== selected.data) throw new Error('Invalid Flayr character data.');
  const url = heroOf(images.data.assets)?.url;
  if (!url) return null;
  const bytes = await readAsset(url);
  const image = inspectImageBytes(bytes, 'still');
  if (!image.ok) throw new Error('Flayr sent a picture that is not a PNG, JPEG or WebP image.');
  return `data:image/${image.format};base64,${bytes.toString('base64')}`;
}

export const FLAYR_CLONE_NOTE =
  "This character speaks with a Flayr voice clone, which works only inside Flayr. Cardea imported the rest of the character and kept the receptionist's own voice.";

function gatewayVoice(voice: z.infer<typeof bibleSchema>['voice']) {
  if (!voice) return {};
  // A clone is synthesized only by Flayr; any stock fields left in the bible are not the voice that speaks.
  if (voice.source === 'clone') return { warning: FLAYR_CLONE_NOTE };
  const raw = voice.gatewayModelId?.trim() ?? '';
  const fields = {
    voice: clean(voice.gatewayVoice, caps.voiceField) || undefined,
    instructions: clean(voice.instructions, caps.voiceInstructions) || undefined,
  };
  const slash = raw.indexOf('/');
  // Older bibles supply a bare model for the configured adapter.
  if (slash < 0) return { voice: { ...fields, model: clean(raw, caps.voiceField) || undefined } };

  const provider = raw.slice(0, slash).toLowerCase();
  const model = raw.slice(slash + 1);
  if (provider !== 'google' && provider !== 'openai') {
    return { warning: 'Unknown Flayr voice provider. Voice skipped. Choose Google or OpenAI in Flayr.' };
  }
  const models: readonly string[] = provider === 'google' ? GOOGLE_SPEECH_MODELS : SPEECH_MODELS;
  if (!models.includes(model)) {
    return {
      warning: `Unsupported Flayr voice model for ${provider}. Voice skipped. Choose a supported speech model.`,
    };
  }
  return { voice: { ...fields, provider, model } };
}

/**
 * The live-agent pack as persona fields: one-line, capped manner notes, a known chattiness, and the "are you a
 * person" line only when it says it is automated (otherwise the fixed rule's own answer is used).
 */
function liveAgentPersona(pack: z.infer<typeof bibleSchema>['liveAgent']) {
  if (!pack) return {};
  const note = (value: string | undefined) => clean(value?.replace(/\s+/g, ' '), caps.mannerNote) || undefined;
  const line = clean(pack.automatedLine?.replace(/\s+/g, ' '), caps.automatedLine);
  const chattiness = CHATTINESS.find((c): c is Chattiness => c === pack.chattiness);
  const fields = {
    greeting: note(pack.greeting),
    decline: note(pack.decline),
    handoff: note(pack.handoff),
    chattiness,
    automated_line: saysAutomated(line) ? line : undefined,
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

/** `text` whole when it fits, else its whole sentences that do, else its whole words. */
function fit(text: string | undefined, max: number): string | undefined {
  const line = mannerLine(text ?? '');
  if (line.length <= max) return line || undefined;
  const head = line.slice(0, max + 1);
  const sentence = Math.max(...['. ', '! ', '? '].map((end) => head.lastIndexOf(end)));
  const word = head.lastIndexOf(' ');
  return head.slice(0, sentence > 0 ? sentence + 1 : word > 0 ? word : max).trim() || undefined;
}

/** The whole items, joined, that fit into `max`. */
function fitItems(items: readonly string[], max: number): string | undefined {
  let out = '';
  for (const item of items.map(mannerLine).filter(Boolean)) {
    const next = out ? `${out}, ${item}` : item;
    if (next.length > max) break;
    out = next;
  }
  return out || fit(items[0], max);
}

/** Whole items that fit the format; one too long for it is left out rather than changed. */
const items = (list: readonly string[] | undefined, count: number): string[] =>
  (list ?? [])
    .map(mannerLine)
    .filter((item) => item !== '' && item.length <= MANNER_CAPS.item)
    .slice(0, count);

/** Flayr's example exchanges (`{ user, character }`); an entry of another shape is skipped. */
function examplesOf(value: unknown): { said: string; answer: string }[] {
  if (!Array.isArray(value)) return [];
  const usable = (text: unknown): string => {
    const line = typeof text === 'string' ? mannerLine(text) : '';
    return line.length <= MANNER_CAPS.text ? line : '';
  };
  return value
    .map((entry: unknown) => {
      const row = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
      return { said: usable(row.user ?? row.said), answer: usable(row.character ?? row.answer) };
    })
    .filter(({ said, answer }) => said !== '' && answer !== '')
    .slice(0, MANNER_CAPS.examples);
}

/** The parts of its personality, one to one (PANT-3656). */
function mannerSettings({ personality: p }: z.infer<typeof bibleSchema>): CharacterManner | undefined {
  if (!p) return undefined;
  return mannerOf({
    traits: items(p.traits, MANNER_CAPS.traits),
    humor: fit(p.humor, MANNER_CAPS.text),
    treats_people: fit(p.treatsAudience, MANNER_CAPS.text),
    catchphrases: items(p.catchphrases, MANNER_CAPS.catchphrases),
    examples: examplesOf(p.exampleExchanges),
  });
}

function settings(bible: z.infer<typeof bibleSchema>) {
  const { identity, personality: p, look, sheet } = bible;
  const tone = identity.toneWords.length ? identity.toneWords : (p?.toneWords ?? []);
  const colors = look?.palette.filter(isHexColor) ?? [];
  const appearance = [identity.kind, look?.styleNotes].filter(Boolean).join('. ');
  const sheetLook = clean(sheet?.look ?? look?.description ?? appearance, caps.look) || undefined;
  const sheetTagline = clean(sheet?.tagline ?? identity.tagline ?? identity.oneLiner, caps.tagline) || undefined;
  const sheetPronouns = clean(sheet?.pronouns ?? identity.pronouns, caps.pronouns) || undefined;
  const hasSheet = Boolean(sheet || sheetLook || sheetTagline || sheetPronouns);
  return {
    format_version: 1,
    name: clean(identity.name, caps.name),
    ...(hasSheet
      ? {
          sheet: {
            age: 'adult' as const,
            ai_labeled: true as const,
            ...(sheetLook ? { look: sheetLook } : {}),
            ...(sheetTagline ? { tagline: sheetTagline } : {}),
            ...(sheetPronouns ? { pronouns: sheetPronouns } : {}),
          },
        }
      : {}),
    persona: {
      // The manner has a file of its own. An older release reads only this, so it still says who the character is.
      tone: fitItems(tone, caps.tone) ?? fit(p?.treatsAudience, caps.tone),
      bio: fit(identity.oneLiner, caps.bio) ?? fitItems(p?.traits ?? [], caps.bio),
      boundaries: p?.boundaries
        .concat(p.bannedPhrases)
        .map((line) => clean(line, caps.boundary))
        .filter(Boolean)
        .slice(0, caps.boundaries),
      sample_lines: p?.sampleLines
        .map((line) => clean(line, caps.sampleLine))
        .filter(Boolean)
        .slice(0, caps.sampleLines),
      ...liveAgentPersona(bible.liveAgent),
    },
    palette: { primary: colors[0], accent: colors[1], background: colors[2], foreground: colors[3] },
  };
}

async function copyImage(folder: string, label: string, url: string, expected?: { width: number; height: number }) {
  let bytes: Buffer;
  try {
    bytes = await readAsset(url);
  } catch {
    return undefined;
  }
  const image = inspectImageBytes(bytes, label);
  if (!image.ok || (expected && (image.width !== expected.width || image.height !== expected.height))) return undefined;
  const file = `${label}.${image.format}`;
  const full = join(folder, file);
  mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
  writeFileSync(full, bytes, { mode: 0o600 });
  return file;
}

const background = z.object({
  id,
  name: z.string().trim().min(1),
  width: z.int().min(1280).max(CHARACTER_IMAGE_MAX_DIMENSION),
  height: z.int().min(720).max(CHARACTER_IMAGE_MAX_DIMENSION),
  url: z.string(),
});

async function copyBackgrounds(folder: string, rows: z.infer<typeof asset>[]) {
  const entries = new Map<string, string>();
  const attempted = new Set<string>();
  for (const row of rows) {
    if (attempted.size >= caps.backgrounds) break;
    const parsed = background.safeParse(row);
    if (!parsed.success) continue;
    const scene = parsed.data;
    // Derive stable filenames without trusting remote IDs or display names as paths.
    const token = createHash('sha256').update(scene.id).digest('hex').slice(0, 16);
    const slug = scene.name
      .slice(0, 128)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^[-_]+|[-_]+$/g, '')
      .slice(0, 32);
    const key = slug && !entries.has(slug) ? slug : `scene-${token}`;
    if (entries.has(key) || attempted.has(token)) continue;
    attempted.add(token);
    const path = await copyImage(folder, `backgrounds/bg-${token}`, scene.url, scene);
    if (path) entries.set(key, path);
  }
  return entries.size ? Object.fromEntries(entries) : undefined;
}

// The download must match the size and SHA-256 Flayr lists, so a swapped or truncated file is skipped.
async function copyModel(folder: string, index: number, model: z.infer<typeof asset>) {
  const { format, bytes: size, sha256, url } = model;
  if (!url || !format || !MODEL_FORMATS.has(format) || !size || !sha256) return undefined;
  if (size > CHARACTER_MODEL_MAX_BYTES) return undefined;
  let bytes: Buffer;
  try {
    bytes = await readAsset(url, CHARACTER_MODEL_MAX_BYTES);
  } catch {
    return undefined;
  }
  if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== sha256.toLowerCase())
    return undefined;
  const file = `models/model-${index}.${format}`;
  if (!inspectModelBytes(bytes, format as SupportedModelFormat, file).ok) return undefined;
  const full = join(folder, file);
  mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
  writeFileSync(full, bytes, { mode: 0o600 });
  return { format: format as SupportedModelFormat, path: file } satisfies CharacterModelEntry;
}

function writeWikiPages(
  folder: string,
  pages: z.infer<typeof wikiInputSchema>[] | undefined,
): CharacterWikiPage[] | undefined {
  if (!pages || pages.length === 0) return undefined;
  const out: CharacterWikiPage[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    if (out.length >= CHARACTER_WIKI_MAX_PAGES) break;
    if (seen.has(page.slug)) continue;
    const title = clean(page.title, caps.wikiTitle);
    const content = page.content.replace(/\0/g, '').trim();
    if (!title || !content) continue;
    const buf = Buffer.from(`${content}\n`, 'utf8');
    if (buf.length > CHARACTER_WIKI_MAX_BYTES) continue;
    seen.add(page.slug);
    const file = `wiki/${page.slug}.md`;
    const full = join(folder, file);
    mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
    writeFileSync(full, buf, { mode: 0o600 });
    out.push({ slug: page.slug, title, path: file });
  }
  return out.length > 0 ? out : undefined;
}

const EYE_PARTS = new Set(['open', 'closed', 'wide', 'squint']);
const BROW_PARTS = new Set(['neutral', 'raised', 'furrowed']);
const MOUTH_SET = new Set<string>(MOUTH_SHAPES);

async function copyLayers(folder: string, approved: z.infer<typeof asset>[]): Promise<CharacterLayers | undefined> {
  const byTag = new Map<string, string>();
  for (const a of approved) {
    const tag = a.canonical ?? a.role;
    if (tag.startsWith('layer:') && a.url && !byTag.has(tag)) {
      byTag.set(tag, a.url);
    }
  }
  const bodyUrl = byTag.get('layer:body');
  if (!bodyUrl) return undefined;
  const body = await copyImage(folder, 'layers/body', bodyUrl);
  if (!body) return undefined;

  const eyes: NonNullable<CharacterLayers['eyes']> | Record<string, string> = {};
  for (const part of EYE_PARTS) {
    const url = byTag.get(`layer:eyes:${part}`);
    if (!url) continue;
    const path = await copyImage(folder, `layers/eyes-${part}`, url);
    if (path) eyes[part] = path;
  }

  const brows: NonNullable<CharacterLayers['brows']> | Record<string, string> = {};
  for (const part of BROW_PARTS) {
    const url = byTag.get(`layer:brows:${part}`);
    if (!url) continue;
    const path = await copyImage(folder, `layers/brows-${part}`, url);
    if (path) brows[part] = path;
  }

  const mouth: Partial<Record<MouthShape, string>> = {};
  for (const shape of MOUTH_SET) {
    const url = byTag.get(`layer:mouth:${shape}`);
    if (!url) continue;
    const path = await copyImage(folder, `layers/mouth-${shape}`, url);
    if (path) mouth[shape as MouthShape] = path;
  }

  return {
    body,
    ...(typeof eyes.open === 'string' ? { eyes: eyes as NonNullable<CharacterLayers['eyes']> } : {}),
    ...(typeof brows.neutral === 'string' ? { brows: brows as NonNullable<CharacterLayers['brows']> } : {}),
    ...(Object.keys(mouth).length > 0 ? { mouth } : {}),
  };
}

async function copyModels(
  folder: string,
  approved: z.infer<typeof asset>[],
): Promise<CharacterModelEntry[] | undefined> {
  const models: CharacterModelEntry[] = [];
  const seen = new Set<string>();
  for (const a of approved) {
    if (models.length >= CHARACTER_MODEL_MAX_COUNT) break;
    // The same file listed twice is copied once.
    const sha = a.sha256?.toLowerCase();
    if (a.role !== 'model' || !sha || seen.has(sha)) continue;
    const copied = await copyModel(folder, models.length + 1, a);
    if (!copied) continue;
    seen.add(sha);
    models.push(copied);
  }
  return models.length > 0 ? models : undefined;
}

export function createFlayrAdapter(key: Secret, base?: string): CharacterAdapter {
  return {
    async prepareFolder(input) {
      const selected = id.safeParse(input[FLAYR_PICK]);
      if (!selected.success) throw new Error('Invalid Flayr character id.');
      const source = selected.data;
      const read = (suffix: string) => readFlayr(key.reveal(), `/${source}${suffix}`, base);
      const detail = z.object({ character }).safeParse(await read(''));
      const bible = z.object({ characterId: id, bible: bibleSchema }).safeParse(await read('/bible'));
      const images = z.object({ characterId: id, assets: z.array(asset) }).safeParse(await read('/assets'));
      if (
        !detail.success ||
        detail.data.character.id !== source ||
        !bible.success ||
        bible.data.characterId !== source ||
        !images.success ||
        images.data.characterId !== source
      )
        throw new Error('Invalid Flayr character data.');
      const eligible = images.data.assets.filter((a) => a.approved && a.url && a.ipCheck?.status !== 'block');
      const approved = eligible.filter((a) => a.role !== 'background');
      const hero = heroOf(images.data.assets);
      const folder = mkdtempSync(join(tmpdir(), 'cardea-flayr-'));
      const cleanup = () => rmSync(folder, { recursive: true, force: true });
      try {
        const idle = hero?.url && (await copyImage(folder, 'idle', hero.url));
        if (!idle) throw new Error('Flayr character needs a valid approved hero.');
        const expressions: string[] = [];
        const faces = new Map<string, string>();
        for (const a of approved.filter((a) => (a.canonical ?? a.role) === 'expression').slice(0, 32)) {
          const path = a.url && (await copyImage(folder, `expression-${expressions.length + 1}`, a.url));
          if (!path) continue;
          expressions.push(path);
          // The first valid face in response order wins. Keep custom states in the expression gallery.
          // Flayr calls the speaking state `talking`.
          const tag = a.state === 'talking' ? 'speaking' : a.state;
          const state = CHARACTER_STATES.find((name) => name === tag);
          if (state && !faces.has(state)) faces.set(state, path);
        }
        const { voice, warning } = gatewayVoice(bible.data.bible.voice);
        const wiki = writeWikiPages(folder, bible.data.bible.wiki);
        const layers = await copyLayers(folder, approved);
        const backgrounds = await copyBackgrounds(
          folder,
          eligible.filter((a) => a.role === 'background'),
        );
        const models = await copyModels(folder, approved);
        writeFileSync(
          join(folder, 'character.yaml'),
          stringify({
            ...settings(bible.data.bible),
            voice,
            states: { idle, ...Object.fromEntries(faces) },
            expressions,
            backgrounds,
            ...(wiki ? { wiki } : {}),
            ...(layers ? { layers } : {}),
            ...(models ? { models } : {}),
          }),
          { mode: 0o600 },
        );
        const manner = mannerSettings(bible.data.bible);
        if (manner) writeFileSync(join(folder, MANNER_FILE), `${JSON.stringify(manner, null, 2)}\n`, { mode: 0o600 });
        const validation = validateCharacterFolder(folder);
        if (!validation.ok) throw new Error('Invalid Flayr character format.');
        return { folder, source, validation, cleanup, ...(warning ? { warning } : {}) };
      } catch (error) {
        cleanup();
        throw error;
      }
    },
  };
}

export const characterFlayrDescriptor: AdapterDescriptor<typeof CHARACTER_CAPABILITY> = {
  descriptorVersion: 1,
  id: FLAYR,
  capability: CHARACTER_CAPABILITY,
  title: 'Flayr',
  summary: 'Copy an existing character from Flayr.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.strictObject({ [FLAYR_PICK]: id }),
  // One linked Flayr account per install (S20): the key is stored at the install and serves every receptionist.
  secrets: [{ name: FLAYR_KEY, purpose: 'Read Flayr characters', required: true }],
  guide: flayrGuide,
  wizardSteps: [
    {
      id: 'import',
      title: 'Import from Flayr',
      help: 'At flayr.social open API keys and create a read key for your brand. Cardea only reads existing characters.',
      fields: [
        { name: FLAYR_KEY, label: 'Flayr API key', kind: 'secret', required: true },
        { name: FLAYR_PICK, label: 'Choose a Flayr character', kind: 'text', required: true },
      ],
    },
  ],
  async create(scope) {
    const key = await scope.secrets.get(FLAYR_KEY);
    if (!key) throw new Error('Missing Flayr key.');
    return createFlayrAdapter(key);
  },
  async doctor() {
    return [{ level: 'ok', message: 'Flayr reader available.' }];
  },
};
