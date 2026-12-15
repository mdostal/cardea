import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AdapterDescriptor, Secret } from '@cardea/conversation';
import { stringify } from 'yaml';
import { z } from 'zod';
import {
  CHARACTER_CAPS as caps,
  inspectImageBytes,
  isHexColor,
  validateCharacterFolder,
} from '../../character/format.js';
import { CHARACTER_CAPABILITY, type CharacterAdapter } from '../../contracts/character.js';
import { stripControl } from '../../screening/config.js';
import { readAsset, readFlayr } from './flayr-http.js';

export const FLAYR = 'character.flayr';
export const FLAYR_KEY = 'api_key';
export const FLAYR_PICK = 'character_id';
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const words = z.array(z.string()).default([]);
const character = z.object({ id, name: z.string() });
const bibleSchema = z.object({
  identity: z.object({ name: z.string(), toneWords: words }),
  personality: z
    .object({ traits: words, toneWords: words, humor: z.string().optional(), sampleLines: words, boundaries: words })
    .optional(),
  voice: z
    .object({
      gatewayModelId: z.string().optional(),
      gatewayVoice: z.string().optional(),
      instructions: z.string().optional(),
    })
    .optional(),
  look: z.object({ palette: words }).optional(),
});
const asset = z.object({
  role: z.string(),
  canonical: z.string().nullish(),
  approved: z.boolean(),
  url: z.string().nullable(),
  ipCheck: z.object({ status: z.string() }).nullish(),
});

function clean(value: string | undefined, max: number) {
  return stripControl(value ?? '')
    .replace(/[\u2028-\u202e\u2066-\u2069]/g, '')
    .slice(0, max)
    .trim();
}

export async function listFlayr(key: Secret) {
  const result = z.object({ characters: z.array(character) }).safeParse(await readFlayr(key.reveal(), '?status=all'));
  if (!result.success) throw new Error('Invalid Flayr character list.');
  return result.data.characters.map(({ id, name }) => ({ id, name: clean(name, caps.name) }));
}

function settings(bible: z.infer<typeof bibleSchema>) {
  const { identity, personality: p, voice, look } = bible;
  const tone = identity.toneWords.length ? identity.toneWords : p?.toneWords;
  const colors = look?.palette.filter(isHexColor) ?? [];
  return {
    format_version: 1,
    name: clean(identity.name, caps.name),
    persona: {
      tone: clean(tone?.join(', '), caps.tone) || undefined,
      bio: clean([p?.traits.join(', '), p?.humor].filter(Boolean).join('. '), caps.bio) || undefined,
      boundaries: p?.boundaries
        .map((line) => clean(line, caps.boundary))
        .filter(Boolean)
        .slice(0, caps.boundaries),
      sample_lines: p?.sampleLines
        .map((line) => clean(line, caps.sampleLine))
        .filter(Boolean)
        .slice(0, caps.sampleLines),
    },
    voice: voice && {
      model: clean(voice.gatewayModelId, caps.voiceField) || undefined,
      voice: clean(voice.gatewayVoice, caps.voiceField) || undefined,
      instructions: clean(voice.instructions, caps.voiceInstructions) || undefined,
    },
    palette: { primary: colors[0], accent: colors[1], background: colors[2], foreground: colors[3] },
  };
}

async function copyImage(folder: string, label: string, url: string) {
  let bytes: Buffer;
  try {
    bytes = await readAsset(url);
  } catch {
    return undefined;
  }
  const image = inspectImageBytes(bytes, label);
  if (!image.ok) return undefined;
  const file = `${label}.${image.format}`;
  writeFileSync(join(folder, file), bytes, { mode: 0o600 });
  return file;
}

export function createFlayrAdapter(key: Secret): CharacterAdapter {
  return {
    async prepareFolder(input) {
      const selected = id.safeParse(input[FLAYR_PICK]);
      if (!selected.success) throw new Error('Invalid Flayr character id.');
      const source = selected.data;
      const read = (suffix: string) => readFlayr(key.reveal(), `/${source}${suffix}`);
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
      const approved = images.data.assets.filter((a) => a.approved && a.url && a.ipCheck?.status !== 'block');
      const hero =
        approved.find((a) => a.canonical === 'hero') ?? approved.find((a) => a.role === 'hero' && !a.canonical);
      const folder = mkdtempSync(join(tmpdir(), 'cardea-flayr-'));
      const cleanup = () => rmSync(folder, { recursive: true, force: true });
      try {
        const idle = hero?.url && (await copyImage(folder, 'idle', hero.url));
        if (!idle) throw new Error('Flayr character needs a valid approved hero.');
        const expressions: string[] = [];
        for (const a of approved.filter((a) => (a.canonical ?? a.role) === 'expression').slice(0, 32)) {
          const path = a.url && (await copyImage(folder, `expression-${expressions.length + 1}`, a.url));
          if (path) expressions.push(path);
        }
        writeFileSync(
          join(folder, 'character.yaml'),
          stringify({ ...settings(bible.data.bible), states: { idle }, expressions }),
          { mode: 0o600 },
        );
        const validation = validateCharacterFolder(folder);
        if (!validation.ok) throw new Error('Invalid Flayr character format.');
        return { folder, source, validation, cleanup };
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
  secrets: [{ name: FLAYR_KEY, purpose: 'Read Flayr characters', required: true, receptionistOnly: true }],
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
