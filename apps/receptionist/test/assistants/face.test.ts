// PANT-3429: each assistant chooses how its face is drawn on the Talk page and the meeting camera: the still
// picture, layered 2D art or the 3D model. Each choice, a choice the character has no files for, the seed that
// keeps an existing install looking as it did, and the fallback on the camera. Invented text only.
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadMeetCamera, meetCameraFace } from '../../src/adapters/channel/meet-browser/camera.js';
import { drawnFace, faceFallbacks, faceOptions } from '../../src/assistants/face.js';
import {
  AssistantsError,
  FACES_SEED_MARKER,
  readAssistants,
  readFace,
  readFaces,
  writeAssistant,
  writeFace,
  writePairing,
} from '../../src/assistants/store.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import { importCharacterFromFolder, readInstalledCharacter } from '../../src/character/store.js';
import type { HomePath } from '../../src/home/resolve.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import { characterGalleryOperation } from '../../src/operations/ops/character-images.js';
import { bindOperations, ForbiddenOperationError } from '../../src/operations/registry.js';
import type { OperationServices } from '../../src/operations/types.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import { type SettingsHome, settingsHome } from '../settings/helpers.js';
import { slug } from '../store/fixtures.js';
import { faceModelBytes } from '../support/face-model.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A copy of the default character, with layered 2D art and a 3D model when asked. */
function characterFolder(files: { layers?: boolean; model?: boolean }): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-face-'));
  tempDirs.push(dir);
  cpSync(defaultCharacterDir(), dir, { recursive: true });
  let yaml = readFileSync(join(dir, 'character.yaml'), 'utf8');
  if (files.layers) {
    copyFileSync(join(dir, 'idle.png'), join(dir, 'body.png'));
    yaml += 'layers:\n  body: body.png\n';
  }
  if (files.model) {
    writeFileSync(join(dir, 'head.glb'), faceModelBytes());
    yaml += 'models:\n  - format: glb\n    path: head.glb\n';
  }
  writeFileSync(join(dir, 'character.yaml'), yaml);
  return dir;
}

/** `studio`'s own assistant wears a character with the given files. */
async function studio(files: { layers?: boolean; model?: boolean } = {}): Promise<SettingsHome> {
  const h = await settingsHome();
  const imported = importCharacterFromFolder(h.home, 'studio', characterFolder(files), {
    adapter: 'character.local',
    source: 'test',
  });
  if (!imported.ok) throw new Error('fixture failed');
  return h;
}

async function registry<T>(home: HomePath, sql: string, params: string[] = []): Promise<T[]> {
  const store = await openStore(join(home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  try {
    if (/^\s*select/i.test(sql)) return await store.all<T>(sql, params);
    await store.run(sql, params);
    return [];
  } finally {
    await store.close();
  }
}

describe('what each face needs', () => {
  it('always has the picture; 2D needs layered art and 3D a model, and says which is missing', async () => {
    const plain = readInstalledCharacter((await studio()).home, 'studio');
    expect(faceOptions(plain)).toEqual([
      { face: 'picture', available: true },
      { face: '2d', available: false, reason: 'the character has no layered 2D art' },
      { face: '3d', available: false, reason: 'the character has no 3D model' },
    ]);
    const full = readInstalledCharacter((await studio({ layers: true, model: true })).home, 'studio');
    expect(faceOptions(full).every((o) => o.available)).toBe(true);
    expect(faceOptions(null)[2]).toEqual({
      face: '3d',
      available: false,
      reason: 'the assistant wears no character',
    });
  });

  it('falls back from 3D to 2D when there is 2D art, then to the picture', () => {
    const all = faceOptions(null).map((o) => ({ ...o, available: true }));
    expect(faceFallbacks('3d', all)).toEqual(['3d', '2d', 'picture']);
    expect(faceFallbacks('2d', all)).toEqual(['2d', 'picture']);
    expect(faceFallbacks('picture', all)).toEqual(['picture']);
    const noArt = all.map((o) => (o.face === '2d' ? { ...o, available: false } : o));
    expect(faceFallbacks('3d', noArt)).toEqual(['3d', 'picture']);
    expect(drawnFace('3d', faceOptions(null))).toBe('picture');
  });
});

describe('choosing a face', () => {
  it('is the picture until chosen, and stores each choice the character has files for', async () => {
    const h = await studio({ layers: true, model: true });
    expect(await readFace(h.home, 'studio')).toBe('picture');
    for (const face of ['3d', '2d', 'picture'] as const) {
      await writeFace(h.home, 'studio', face);
      expect(await readFace(h.home, 'studio')).toBe(face);
    }
  });

  it('refuses a face the character has no files for, with the reason, and keeps the old choice', async () => {
    const h = await studio({ layers: true });
    await writeFace(h.home, 'studio', '2d');
    const refused = writeFace(h.home, 'studio', '3d');
    await expect(refused).rejects.toThrow(AssistantsError);
    await expect(refused).rejects.toThrow('studio cannot use the 3d face: the character has no 3D model.');
    expect(await readFace(h.home, 'studio')).toBe('2d');
    await expect(writeFace(h.home, 'nobody', 'picture')).rejects.toThrow('There is no assistant nobody.');
  });

  it('is one operation: assistants.face sets it, assistants.list and the gallery show it', async () => {
    const h = await studio({ model: true });
    const ctx = createOperationContext({
      home: h.home,
      services: {} as OperationServices,
      via: 'api',
      scopes: ['read', 'write'],
    });
    const bound = bindOperations(operations, { id: 'tok_all', scopes: ['read', 'write'], receptionists: 'all' });
    const set = await bound.invoke(ctx, 'assistants.face', { assistant: 'studio', face: '3d' });
    expect(set).toEqual({
      slug: 'studio',
      face: '3d',
      face_drawn: '3d',
      faces: [
        { face: 'picture', available: true, reason: null },
        { face: '2d', available: false, reason: 'the character has no layered 2D art' },
        { face: '3d', available: true, reason: null },
      ],
    });
    await expect(bound.invoke(ctx, 'assistants.face', { assistant: 'studio', face: '2d' })).rejects.toThrow(
      /no layered 2D art/,
    );
    const listed = (await bound.invoke(ctx, 'assistants.list', {})) as {
      assistants: { slug: string; face: string; face_drawn: string }[];
    };
    expect(listed.assistants.find((a) => a.slug === 'studio')).toMatchObject({ face: '3d', face_drawn: '3d' });
    const gallery = await characterGalleryOperation.handler(ctx, {
      slug: slug('studio'),
    });
    expect(gallery.face).toMatchObject({ assistant: 'studio', chosen: '3d', drawn: '3d' });
  });

  it('a token limited to another receptionist cannot change it', async () => {
    const h = await studio();
    await h.add('annex');
    const ctx = createOperationContext({
      home: h.home,
      services: {} as OperationServices,
      via: 'api',
      scopes: ['read', 'write'],
    });
    const bound = bindOperations(operations, { id: 'tok_annex', scopes: ['read', 'write'], receptionists: ['annex'] });
    await expect(bound.invoke(ctx, 'assistants.face', { assistant: 'studio', face: 'picture' })).rejects.toThrow(
      ForbiddenOperationError,
    );
    await bound.invoke(ctx, 'assistants.face', { assistant: 'annex', face: 'picture' });
  });

  it('goes with the assistant when it is removed', async () => {
    const h = await studio();
    await writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: null });
    await writeFace(h.home, 'ada', 'picture');
    expect((await readFaces(h.home)).ada).toBe('picture');
    expect((await h.run(['assistants', 'remove', 'ada'], { confirm: async () => true })).err).toBe('');
    expect((await readFaces(h.home)).ada).toBeUndefined();
  });
});

describe('an install that predates the choice', () => {
  it('a new install seeds nothing: every assistant is drawn as the picture', async () => {
    const h = await studio({ layers: true, model: true });
    await readAssistants(h.home);
    expect(await registry(h.home, 'select key from meta where key = ?', [FACES_SEED_MARKER])).toEqual([]);
    expect(await readFaces(h.home)).toEqual({});
  });

  it('keeps 3D for a character with a model and 2D for one with only layered art, once', async () => {
    const h = await studio({ model: true });
    await h.add('annex');
    importCharacterFromFolder(h.home, 'annex', characterFolder({ layers: true }), {
      adapter: 'character.local',
      source: 'test',
    });
    await writeAssistant(h.home, { slug: 'ada', name: 'Ada', personality: {}, character: null });
    await writePairing(h.home, { role: 'annex', audience: 'outside', defaultAssistant: 'annex', allowed: ['ada'] });
    // As migration 0022 leaves an install that already had receptionists.
    await registry(h.home, "insert into meta (key, value) values (?, 'pending')", [FACES_SEED_MARKER]);

    expect(await readFaces(h.home)).toEqual({ studio: '3d', annex: '2d' });
    expect(await registry(h.home, 'select key from meta where key = ?', [FACES_SEED_MARKER])).toEqual([]);
    // Seeded once: a later choice stands.
    await writeFace(h.home, 'studio', 'picture');
    expect((await readFaces(h.home)).studio).toBe('picture');
  });
});

describe('the meeting camera', () => {
  async function camera(files: { layers?: boolean; model?: boolean }) {
    return (await studio(files)).home;
  }

  it('draws the picture without layers, 2D with them, and 3D with the model', async () => {
    const home = await camera({ layers: true, model: true });
    const picture = loadMeetCamera(home, 'studio', 'picture', () => {}, {});
    expect(picture?.states.idle).toMatch(/^data:image\//);
    expect(picture?.layers).toBeUndefined();
    expect(picture?.liveFace).toBeUndefined();
    const flat = loadMeetCamera(home, 'studio', '2d', () => {}, {});
    expect(flat?.layers?.body).toMatch(/^data:image\//);
    expect(flat?.liveFace).toBeUndefined();
    expect(loadMeetCamera(home, 'studio', '3d', () => {}, {})?.liveFace).toBeDefined();
  });

  it('falls back from 3D to the 2D art, saying why, when the model cannot be drawn', async () => {
    const home = await camera({ layers: true });
    const reasons: string[] = [];
    const fell = loadMeetCamera(home, 'studio', '3d', (r) => reasons.push(r), {});
    expect(fell?.liveFace).toBeUndefined();
    expect(fell?.layers?.body).toBeDefined();
    expect(reasons).toEqual(['the character has no 3D model']);
  });

  it("follows the assistant's choice unless meet_camera forces the 3D face", () => {
    expect(meetCameraFace('stills', '2d')).toBe('2d');
    expect(meetCameraFace('stills', 'picture')).toBe('picture');
    expect(meetCameraFace('character.live-face', 'picture')).toBe('3d');
  });
});
