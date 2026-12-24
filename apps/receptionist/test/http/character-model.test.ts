// The character model route (PANT-3421): on the operator listener only, closed behind the token, `read` and the
// receptionist, and it sends only the model the character's own folder holds.
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { TokenRecord } from '../../src/home/token.js';
import { CHARACTER_MODEL_ROUTE, characterModelMount } from '../../src/http/character-model.js';
import { createOperatorServer } from '../../src/http/operator.js';
import { createPublicServer } from '../../src/http/public.js';
import { makeHome } from '../store/fixtures.js';
import { installCharacterWithModel } from '../support/character-with-model.js';
import { faceModelBytes } from '../support/face-model.js';
import { bearer, captureLogger, RECEPTIONISTS, TOKEN, track } from './support.js';

const TOKENS: Record<string, TokenRecord> = {
  'token-write-only-000000001': { id: 'tok_write', scopes: ['write'], receptionists: 'all' },
  'token-read-annex-000000001': { id: 'tok_annex', scopes: ['read'], receptionists: ['annex'] },
  'token-read-studio-00000001': { id: 'tok_studio', scopes: ['read'], receptionists: ['studio'] },
  'token-read-all-00000000001': { id: 'tok_all', scopes: ['read'], receptionists: 'all' },
};

function server() {
  const home = makeHome();
  mkdirSync(join(home, 'receptionists'), { recursive: true });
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
      characterModel: characterModelMount({ home }),
    }),
  );
  const get = (query: string, token?: string) =>
    app.inject({
      method: 'GET',
      url: `${CHARACTER_MODEL_ROUTE}${query}`,
      headers: token === undefined ? {} : bearer(token),
    });
  return { home, get };
}

describe('the character model route (PANT-3421)', () => {
  it('sends the model to a caller who may read the receptionist, and to nobody else', async () => {
    const { home, get } = server();
    const model = Buffer.from(faceModelBytes({ vrm: 1 }));
    const { id } = installCharacterWithModel(home, 'studio', model, 'vrm');

    expect((await get('?slug=studio')).statusCode).toBe(401);
    expect((await get('?slug=studio', 'token-write-only-000000001')).statusCode).toBe(403);
    expect((await get('?slug=studio', 'token-read-annex-000000001')).statusCode).toBe(403);
    // A character named by its id belongs to no one receptionist.
    expect((await get(`?id=${id}`, 'token-read-studio-00000001')).statusCode).toBe(403);

    const sent = await get('?slug=studio', 'token-read-studio-00000001');
    expect(sent.statusCode).toBe(200);
    expect(sent.rawPayload.equals(model)).toBe(true);
    expect(sent.headers['x-content-type-options']).toBe('nosniff');
    expect(sent.headers['cache-control']).toBe('no-store');
    expect((await get(`?id=${id}`, 'token-read-all-00000000001')).rawPayload.equals(model)).toBe(true);
  });

  it('answers 404 for no character, a bad name, or both names at once', async () => {
    const { get } = server();
    for (const query of ['', '?slug=studio', '?slug=../studio', '?id=../../etc', '?slug=studio&id=default']) {
      expect((await get(query, TOKEN)).statusCode, query).toBe(404);
    }
  });

  it('never follows a model out of the character’s own folder', async () => {
    const { home, get } = server();
    const { dir } = installCharacterWithModel(home, 'studio', faceModelBytes(), 'glb');
    writeFileSync(join(home, 'private.glb'), 'something else in the home');
    rmSync(join(dir, 'head.glb'));
    symlinkSync(join(home, 'private.glb'), join(dir, 'head.glb'));
    const reply = await get('?slug=studio', TOKEN);
    expect(reply.statusCode).toBe(404);
    expect(reply.body).not.toContain('something else');
  });

  it('is not on the public listener', async () => {
    const pub = track(createPublicServer());
    const reply = await pub.inject({
      method: 'GET',
      url: `${CHARACTER_MODEL_ROUTE}?slug=studio`,
      headers: bearer(TOKEN),
    });
    expect(reply.statusCode).toBe(404);
  });
});
