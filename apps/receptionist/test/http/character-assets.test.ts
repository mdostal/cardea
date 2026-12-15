import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultCharacterDir } from '../../src/character/default.js';
import { importCharacterFromFolder } from '../../src/character/store.js';
import { createPublicServer } from '../../src/http/public.js';
import { exchange, initialised, pair, uiServer } from '../control/ui/support.js';
import { track } from './support.js';

it('S9.51 only the scoped operator session gets checked bytes, even with a misleading suffix', async () => {
  const home = await initialised();
  const dir = join(home, 'example');
  mkdirSync(dir);
  const png = readFileSync(join(defaultCharacterDir(), 'idle.png'));
  writeFileSync(join(dir, 'face.jpg'), png);
  writeFileSync(join(dir, 'character.yaml'), 'format_version: 1\nname: Example\nstates: {idle: face.jpg}\n');
  const imported = importCharacterFromFolder(home, 'studio', dir, { adapter: 'character.local', source: 'local' });
  if (!imported.ok) throw new Error('fixture failed');
  const image = imported.character.images[0]?.id;
  const server = uiServer(home);
  const { code } = await pair(home, '--receptionist', 'studio');
  const { token } = (await exchange(server, { code })).json();
  const request = {
    method: 'POST' as const,
    url: '/api/v1/operations/character.gallery',
    headers: { accept: 'image/*', authorization: `Bearer ${token}` },
    payload: { slug: 'studio', image },
  };
  const publicServer = track(createPublicServer());
  expect((await publicServer.inject(request)).statusCode).toBe(404);
  expect((await server.inject({ ...request, headers: { accept: 'image/*' } })).statusCode).toBe(401);
  expect((await server.inject({ ...request, payload: { slug: 'annex', image } })).statusCode).toBe(403);
  const response = await server.inject(request);
  expect(response.statusCode).toBe(200);
  expect(response.headers['content-type']).toBe('image/png');
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.rawPayload.equals(png)).toBe(true);
  writeFileSync(join(imported.character.dir, 'face.jpg'), '<html>');
  expect((await server.inject(request)).statusCode).toBe(404);
});
