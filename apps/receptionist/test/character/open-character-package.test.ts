// Full open-character package acceptance tests (PANT-2691, D70):
// character sheet (adult, AI-labeled), wiki pages, expressions per state,
// layered 2D art (body, eyes, brows, mouth shapes A-F + G, H, X), 3D models (glTF/VRM),
// Flayr adapter import, operations, and Meet camera payload.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { loadMeetCameraConfig } from '../../src/adapters/channel/meet-browser/camera.js';
import {
  inspectModelBytes,
  inspectWikiBytes,
  MOUTH_SHAPES,
  validateCharacterFolder,
} from '../../src/character/format.js';
import { importCharacterFromFolder, readInstalledCharacter } from '../../src/character/store.js';
import type { HomePath } from '../../src/home/resolve.js';
import { characterShowOperation, characterValidateOperation } from '../../src/operations/ops/character.js';
import { characterGalleryOperation } from '../../src/operations/ops/character-images.js';
import type { Slug } from '../../src/store/slug.js';

// Minimal valid 1x1 PNG buffer (67 bytes).
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

// Minimal valid GLB / VRM binary header (12 bytes: "glTF", version 2, length 12).
function tinyGlb(): Buffer {
  const buf = Buffer.alloc(12);
  buf.write('glTF', 0, 'ascii');
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(12, 8);
  return buf;
}

const TINY_GLTF = Buffer.from(JSON.stringify({ asset: { version: '2.0' } }), 'utf8');

function writeFile(root: string, rel: string, data: Buffer | string) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, data);
}

const cleanupDirs: string[] = [];
afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanupDirs.push(dir);
  return dir;
}

function buildFullPackageFolder(): string {
  const folder = makeTempDir('cardea-open-char-');
  writeFile(folder, 'states/idle.png', TINY_PNG);
  writeFile(folder, 'states/speaking.png', TINY_PNG);
  writeFile(folder, 'states/pleased.png', TINY_PNG);

  writeFile(folder, 'layers/body.png', TINY_PNG);
  writeFile(folder, 'layers/eyes-open.png', TINY_PNG);
  writeFile(folder, 'layers/eyes-closed.png', TINY_PNG);
  writeFile(folder, 'layers/eyes-wide.png', TINY_PNG);
  writeFile(folder, 'layers/brows-neutral.png', TINY_PNG);
  writeFile(folder, 'layers/brows-raised.png', TINY_PNG);
  writeFile(folder, 'layers/brows-furrowed.png', TINY_PNG);
  const mouth: Record<string, string> = {};
  for (const shape of MOUTH_SHAPES) {
    const path = `layers/mouth-${shape}.png`;
    writeFile(folder, path, TINY_PNG);
    mouth[shape] = path;
  }

  writeFile(folder, 'wiki/overview.md', '# Test Character\n\nAn AI receptionist test profile.\n');
  writeFile(folder, 'wiki/faq.md', '# FAQ\n\nAlways discloses AI identity.\n');

  writeFile(folder, 'models/avatar.vrm', tinyGlb());
  writeFile(folder, 'models/avatar.gltf', TINY_GLTF);

  const manifest = {
    format_version: 1,
    name: 'Test Receptionist',
    sheet: {
      age: 'adult',
      ai_labeled: true,
      look: 'Friendly geometric test avatar in teal and slate.',
      tagline: 'Clear, helpful front-desk AI.',
      pronouns: 'they/them',
    },
    wiki: [
      { slug: 'overview', title: 'Overview', path: 'wiki/overview.md' },
      { slug: 'faq', title: 'FAQ', path: 'wiki/faq.md' },
    ],
    states: {
      idle: 'states/idle.png',
      speaking: 'states/speaking.png',
      pleased: 'states/pleased.png',
    },
    layers: {
      body: 'layers/body.png',
      eyes: {
        open: 'layers/eyes-open.png',
        closed: 'layers/eyes-closed.png',
        wide: 'layers/eyes-wide.png',
      },
      brows: {
        neutral: 'layers/brows-neutral.png',
        raised: 'layers/brows-raised.png',
        furrowed: 'layers/brows-furrowed.png',
      },
      mouth,
    },
    models: [
      { format: 'vrm', path: 'models/avatar.vrm' },
      { format: 'gltf', path: 'models/avatar.gltf' },
    ],
    voice: {
      provider: 'openai',
      model: 'gpt-4o-mini-tts',
      voice: 'alloy',
      instructions: 'Warm and clear.',
    },
    persona: {
      role: 'Front-desk receptionist',
      tone: 'Warm and concise',
      bio: 'Synthetic test persona.',
    },
  };
  writeFile(folder, 'character.yaml', stringify(manifest));
  return folder;
}

describe('full open-character package (PANT-2691, D70)', () => {
  it('validates, imports, serves operations, and builds layered Meet camera config', async () => {
    const pkg = buildFullPackageFolder();
    const validation = validateCharacterFolder(pkg);
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;

    expect(validation.manifest.sheet?.age).toBe('adult');
    expect(validation.manifest.sheet?.ai_labeled).toBe(true);
    expect(validation.wiki).toHaveLength(2);
    expect(validation.models).toHaveLength(2);
    expect(validation.models.map((m) => m.format)).toEqual(['vrm', 'gltf']);

    const home = makeTempDir('cardea-home-') as HomePath;
    mkdirSync(join(home, 'receptionists'), { recursive: true });
    const imported = importCharacterFromFolder(home, 'front-desk', pkg, {
      adapter: 'character.local',
      source: pkg,
    });
    expect(imported.ok).toBe(true);

    const installed = readInstalledCharacter(home, 'front-desk');
    expect(installed).not.toBeNull();
    expect(installed?.wiki).toHaveLength(2);
    expect(installed?.models).toHaveLength(2);

    const ctx = { home } as Parameters<typeof characterShowOperation.handler>[0];
    const slug = 'front-desk' as Slug;
    const shown = await characterShowOperation.handler(ctx, { slug });
    expect(shown.installed).toBe(true);
    expect(shown.sheet?.age).toBe('adult');
    expect(shown.sheet?.ai_labeled).toBe(true);
    expect(shown.wiki).toHaveLength(2);
    expect(shown.hasLayers).toBe(true);
    expect(shown.mouthShapes).toEqual([...MOUTH_SHAPES]);
    expect(shown.models.map((m) => m.format)).toEqual(['vrm', 'gltf']);

    const validated = await characterValidateOperation.handler(ctx, { folder: pkg });
    expect(validated.ok).toBe(true);
    expect(validated.wiki).toBe(2);
    expect(validated.layers).toBe(true);
    expect(validated.models).toBe(2);

    const gallery = await characterGalleryOperation.handler(ctx, { slug });
    expect(gallery.layers?.body).toMatch(/^[a-f0-9]{64}$/);
    expect(gallery.layers?.eyes?.open).toMatch(/^[a-f0-9]{64}$/);
    expect(gallery.layers?.brows?.neutral).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.keys(gallery.layers?.mouth ?? {})).toEqual([...MOUTH_SHAPES]);
    expect(gallery.profile?.ai_labeled).toBe(true);
    expect(gallery.profile?.wiki).toHaveLength(2);
    expect(gallery.profile?.models).toHaveLength(2);

    const camera = loadMeetCameraConfig(home, 'front-desk');
    expect(camera).toBeDefined();
    expect(camera?.layers?.body).toMatch(/^data:image\/png;base64,/);
    expect(camera?.layers?.eyes?.closed).toMatch(/^data:image\/png;base64,/);
    expect(camera?.layers?.brows?.raised).toMatch(/^data:image\/png;base64,/);
    for (const shape of MOUTH_SHAPES) {
      expect(camera?.layers?.mouth?.[shape]).toMatch(/^data:image\/png;base64,/);
    }
  });

  it('refuses non-adult age, non-AI label, binary wiki, and invalid 3D models', () => {
    const badSheet = makeTempDir('cardea-bad-sheet-');
    writeFile(badSheet, 'idle.png', TINY_PNG);
    writeFile(
      badSheet,
      'character.yaml',
      stringify({
        format_version: 1,
        name: 'Bad Sheet',
        sheet: { age: 'teen', ai_labeled: false },
        states: { idle: 'idle.png' },
      }),
    );
    const res = validateCharacterFolder(badSheet);
    expect(res.ok).toBe(false);

    expect(inspectWikiBytes(Buffer.from([0x00, 0x01]), 'bad.md').ok).toBe(false);
    expect(inspectModelBytes(Buffer.from('not-a-glb'), 'vrm', 'bad.vrm').ok).toBe(false);
    expect(inspectModelBytes(Buffer.from('<html></html>'), 'gltf', 'bad.gltf').ok).toBe(false);
    expect(inspectModelBytes(tinyGlb(), 'vrm', 'good.vrm').ok).toBe(true);
    expect(inspectModelBytes(TINY_GLTF, 'gltf', 'good.gltf').ok).toBe(true);
  });
});
