// PANT-3421: the character model route sends the live face a character's own 3D model as one self-contained
// GLB, behind the token and the receptionist, and refuses a model that names a file or address outside itself.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultCharacterDir } from '../../src/character/default.js';
import { CHARACTER_MODEL_MAX_BYTES } from '../../src/character/format.js';
import { modelForBrowser } from '../../src/character/model-file.js';
import { importCharacterFromFolder, readInstalledCharacter } from '../../src/character/store.js';
import { resolveHome } from '../../src/home/resolve.js';
import type { TokenRecord } from '../../src/home/token.js';
import { characterModelMount } from '../../src/http/character-model.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { faceModelBytes, glbOf } from '../support/face-model.js';
import { bearer, captureLogger, RECEPTIONISTS, TOKEN, track } from './support.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const TOKENS: Record<string, TokenRecord> = {
  'token-read-studio-00000001': { id: 'tok_studio', scopes: ['read'], receptionists: ['studio'] },
  'token-read-annex-000000001': { id: 'tok_annex', scopes: ['read'], receptionists: ['annex'] },
  'token-write-only-000000001': { id: 'tok_write', scopes: ['write'], receptionists: 'all' },
};

/** An install with receptionist `studio` wearing a character, with `model` as its 3D model when given. */
function install(model?: { bytes: Uint8Array; format: 'glb' | 'gltf' | 'vrm'; file: string }) {
  const dir = mkdtempSync(join(tmpdir(), 'cardea-character-model-'));
  tempDirs.push(dir);
  mkdirSync(join(dir, 'receptionists'), { recursive: true });
  const home = resolveHome({ env: { CARDEA_HOME: dir } });
  const source = join(dir, 'source');
  cpSync(defaultCharacterDir(), source, { recursive: true });
  if (model) {
    writeFileSync(join(source, model.file), model.bytes);
    const yaml = readFileSync(join(source, 'character.yaml'), 'utf8');
    writeFileSync(
      join(source, 'character.yaml'),
      `${yaml}models:\n  - format: ${model.format}\n    path: ${model.file}\n`,
    );
  }
  const imported = importCharacterFromFolder(home, 'studio', source, { adapter: 'character.local', source: 'test' });
  expect(imported.ok).toBe(true);
  const app = track(
    createOperatorServer({
      version: '9.9.9-test',
      host: '127.0.0.1',
      port: 0,
      logger: captureLogger().log,
      api: {
        readToken: async () => TOKEN,
        listReceptionists: async () => RECEPTIONISTS,
        resolveBearer: async (presented) =>
          presented === TOKEN
            ? { id: 'tok_operator', scopes: ['read', 'read_sensitive', 'write', 'admin'], receptionists: 'all' }
            : TOKENS[presented],
      },
      characterModels: characterModelMount({
        home,
        // `annex` is answered by an assistant wearing the studio's character; nobody else answers for `studio`.
        answering: async (slug) =>
          slug === 'annex' ? { character: readInstalledCharacter(home, 'studio' as never) } : undefined,
      }),
    }),
  );
  const get = (ref: string, headers: Record<string, string> = bearer(TOKEN)) =>
    app.inject({ method: 'GET', url: `/api/v1/characters/${ref}/model`, headers });
  return { home, app, get };
}

describe('the character model route (PANT-3421)', () => {
  it('sends a VRM as a GLB, with no-store and nosniff, to the operator', async () => {
    const bytes = faceModelBytes({ vrm: 1 });
    const { get } = install({ bytes, format: 'vrm', file: 'face.vrm' });
    const answer = await get('studio');
    expect(answer.statusCode).toBe(200);
    expect(answer.headers['content-type']).toBe('model/gltf-binary');
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(answer.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(answer.rawPayload, Buffer.from(bytes))).toBe(0);
  });

  it('needs the token, `read` and the receptionist; the library id form needs all receptionists', async () => {
    const { get } = install({ bytes: faceModelBytes(), format: 'glb', file: 'head.glb' });
    expect((await get('studio', {})).statusCode).toBe(401);
    expect((await get('studio', bearer('token-read-studio-00000001'))).statusCode).toBe(200);
    expect((await get('studio', bearer('token-read-annex-000000001'))).statusCode).toBe(403);
    expect((await get('studio', bearer('token-write-only-000000001'))).statusCode).toBe(403);
    expect((await get('default', bearer('token-read-studio-00000001'))).statusCode).toBe(403);
    expect((await get('..%2Fetc')).statusCode).toBe(404);
  });

  it('answers 404 for a character without a model, and for an unknown receptionist', async () => {
    const { get } = install();
    expect((await get('studio')).json()).toEqual({ error: 'no_model' });
    expect((await get('nobody')).statusCode).toBe(404);
  });

  it('PANT-3708: ?answering=1 sends the model of the assistant that answers, behind the same receptionist check', async () => {
    const bytes = faceModelBytes({ vrm: 1 });
    const { app, get } = install({ bytes, format: 'vrm', file: 'face.vrm' });
    const answering = (ref: string, token = TOKEN) =>
      app.inject({ method: 'GET', url: `/api/v1/characters/${ref}/model?answering=1`, headers: bearer(token) });
    expect((await get('annex')).statusCode).toBe(404);
    expect(Buffer.compare((await answering('annex')).rawPayload, Buffer.from(bytes))).toBe(0);
    expect((await answering('annex', 'token-read-annex-000000001')).statusCode).toBe(200);
    expect((await answering('annex', 'token-read-studio-00000001')).statusCode).toBe(403);
    expect((await answering('studio')).statusCode).toBe(200);
  });

  it('packs glTF JSON with data-URI buffers into one GLB', async () => {
    const { get } = install({ bytes: faceModelBytes({ json: 'data-uri' }), format: 'gltf', file: 'head.gltf' });
    const answer = await get('studio');
    expect(answer.statusCode).toBe(200);
    expect(answer.rawPayload.readUInt32LE(0)).toBe(0x46546c67);
    const length = answer.rawPayload.readUInt32LE(12);
    const json = JSON.parse(answer.rawPayload.subarray(20, 20 + length).toString('utf8'));
    expect(json.buffers).toEqual([{ byteLength: expect.any(Number) }]);
    expect(JSON.stringify(json)).not.toContain('data:');
  });
});

describe('modelForBrowser (PANT-3421)', () => {
  it('refuses a buffer or an image outside the file, whatever the address', () => {
    expect(modelForBrowser(Buffer.from(faceModelBytes({ json: 'external' })))).toEqual({
      ok: false,
      reason: 'the model names a file or address outside itself',
    });
    const outside = glbOf(
      { asset: { version: '2.0' }, buffers: [{ byteLength: 4 }], images: [{ uri: 'https://example.invalid/a.png' }] },
      new Uint8Array(4),
    );
    expect(modelForBrowser(Buffer.from(outside))).toEqual({
      ok: false,
      reason: 'the model names a file or address outside itself',
    });
    const gltf = JSON.stringify({
      asset: { version: '2.0' },
      buffers: [{ byteLength: 4, uri: 'data:application/octet-stream;base64,AAAAAA==' }],
      images: [{ uri: 'data:text/html;base64,PHNjcmlwdD4=' }],
    });
    expect(modelForBrowser(Buffer.from(gltf)).ok).toBe(false);
  });

  it('refuses junk, a cut-short GLB and anything over the size limit', () => {
    expect(modelForBrowser(Buffer.from('not a model')).ok).toBe(false);
    const bytes = Buffer.from(faceModelBytes());
    expect(modelForBrowser(bytes.subarray(0, bytes.length - 64)).ok).toBe(false);
    expect(modelForBrowser(Buffer.alloc(CHARACTER_MODEL_MAX_BYTES + 1))).toEqual({
      ok: false,
      reason: 'the model is over 50 MiB',
    });
  });
});
