// S20.90, S20.91, S20.93 (s20-flayr-pick-import): "Add from Flayr" from a signed-in browser against the fake
// Flayr at the HTTPS boundary, so the real status handling, byte checks and image limits run without a network.
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FLAYR } from '../../src/adapters/character/flayr.js';
import { readLibraryCharacter } from '../../src/character/library.js';
import { readInstalledCharacter } from '../../src/character/store.js';
import { fakeFlayr, install } from '../adapters/flayr-fake.js';
import { exchange, pair, SAME_ORIGIN, uiServer } from '../control/ui/support.js';

afterEach(() => vi.restoreAllMocks());

const CANNOT_EXPORT = 'Flayr says this account cannot export characters yet';

/** An install whose Flayr account is linked, and a browser signed in to it. */
async function signedIn() {
  const flayr = fakeFlayr();
  const { h } = await install();
  const app = uiServer(h.home, { services: h.services as never });
  // Paired for every receptionist of the install, so it may ask for an install-wide change (D110).
  const { code } = await pair(h.home, '--receptionist', 'studio');
  const { token } = (await exchange(app, { code, device: 'Test phone' })).json() as { token: string };
  const call = (name: string, payload: object, accept?: string) =>
    app.inject({
      method: 'POST',
      url: `/api/v1/operations/${name}`,
      headers: { ...SAME_ORIGIN, authorization: `Bearer ${token}`, ...(accept ? { accept } : {}) },
      payload,
    });
  return { ...flayr, h, app, call };
}

async function closed(app: FastifyInstance) {
  await app.close();
}

describe('s20-flayr-pick-import', () => {
  it('S20.90: the picked character of two lands in the library with source Flayr, its talking images on speaking', async () => {
    const { h, app, call, assets } = await signedIn();
    try {
      assets.push({ role: 'expression', approved: true, url: 'https://images.example/talk', state: 'talking' });
      const listed = await call('character.flayr.list', {});
      expect(listed.statusCode, listed.body).toBe(200);
      expect(listed.json().data.characters.map((one: { id: string }) => one.id)).toEqual(['one', 'two']);
      // Flayr's names are outside text: marked untrusted for clients (D47).
      expect(JSON.stringify(listed.json())).toContain('untrusted');

      const worn = readInstalledCharacter(h.home, 'studio');
      // A browser imports from Flayr into the library only.
      expect((await call('character.import', { flayr: 'two', slug: 'studio' })).statusCode).toBe(400);
      const confirm = 'Bring the character two from Flayr into the character library.';
      const asked = await call('character.import', { flayr: 'two' });
      expect(asked.statusCode, asked.body).toBe(409);
      expect(asked.json().error.confirm).toBe(confirm);

      const imported = await call('character.import', { flayr: 'two', confirm });
      expect(imported.statusCode, imported.body).toBe(200);
      const { id, receptionist } = imported.json().data;
      expect(receptionist).toBeNull();
      const character = readLibraryCharacter(h.home, id);
      expect(character?.source).toMatchObject({ adapter: FLAYR, source: 'two' });
      expect(character?.manifest.states.speaking).toBeDefined();
      expect(character?.manifest.states.speaking).not.toBe(character?.manifest.states.idle);
      // `talking` is Flayr's word, never a state of its own; the receptionist keeps what it wears.
      expect(Object.keys(character?.manifest.states ?? {})).not.toContain('talking');
      expect(readInstalledCharacter(h.home, 'studio')?.id).toBe(worn?.id);
    } finally {
      await closed(app);
    }
  });

  it('S20.91: a still that is not PNG, JPEG or WebP is refused and not served', async () => {
    const { app, call, assets } = await signedIn();
    try {
      const shown = await call('character.flayr.still', { id: 'two' }, 'image/*');
      expect(shown.statusCode).toBe(200);
      expect(shown.headers['content-type']).toBe('image/png');
      expect(shown.headers['x-content-type-options']).toBe('nosniff');

      const hero = assets.find((one) => one.role === 'hero');
      if (hero) hero.url = 'https://images.example/html';
      for (const accept of ['image/*', undefined]) {
        const refused = await call('character.flayr.still', { id: 'two' }, accept);
        expect(refused.statusCode, accept).toBe(400);
        expect(refused.body).not.toContain('<html>');
        expect(refused.json().error.message).toBe('Flayr sent a picture that is not a PNG, JPEG or WebP image.');
      }
    } finally {
      await closed(app);
    }
  });

  it('S20.93: Flayr answers 429; the plain message, exactly one request, no retry', async () => {
    const { app, call, requests, statuses } = await signedIn();
    try {
      for (const status of [429, 402]) {
        statuses['/api/v2/characters/two'] = status;
        const count = requests.length;
        const confirm = 'Bring the character two from Flayr into the character library.';
        const refused = await call('character.import', { flayr: 'two', confirm });
        expect(refused.statusCode, String(status)).toBe(400);
        expect(refused.json().error.message).toBe(CANNOT_EXPORT);
        expect(requests.slice(count).map((one) => one.path)).toEqual(['/api/v2/characters/two']);
      }
      statuses['/api/v2/characters?status=all'] = 429;
      const count = requests.length;
      const listed = await call('character.flayr.list', {});
      expect(listed.json().error.message).toBe(CANNOT_EXPORT);
      expect(requests.length - count).toBe(1);
    } finally {
      await closed(app);
    }
  });
});
