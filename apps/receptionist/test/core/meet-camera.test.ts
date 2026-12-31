// PANT-4774: whoever answers in a Google Meet has a picture. Without a character of its own, or with one that
// cannot be read, it is the bundled default one, never an empty tile.
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultMeetCamera } from '../../src/adapters/index.js';
import { defaultCharacterDir } from '../../src/character/default.js';
import { importCharacterFromFolder } from '../../src/character/store.js';
import { meetCameraOf } from '../../src/core/meet-camera.js';
import { settingsHome } from '../settings/helpers.js';

const person = { confirm: async () => true };
const homeWithAssistant = async (...more: string[]) => {
  const h = await settingsHome();
  importCharacterFromFolder(h.home, 'studio', defaultCharacterDir(), { adapter: 'default', source: 'default' });
  for (const argv of [
    ['assistants', 'set', 'bo', '--name', 'Bo', ...more],
    ['roles', 'assign', 'studio', '--audience', 'outside', '--default', 'bo'],
  ])
    expect((await h.run(argv, person)).err).toBe('');
  return h;
};

it('a receptionist without a character shows the default picture', async () => {
  const h = await settingsHome();
  const camera = await meetCameraOf(h.home, 'studio', undefined);
  expect(camera).toBeDefined();
  expect(camera).toEqual(defaultMeetCamera());
});

it('an assistant without a character shows the default picture too', async () => {
  const h = await homeWithAssistant();
  expect(await meetCameraOf(h.home, 'studio', undefined)).toEqual(defaultMeetCamera());
});

it('a character that cannot be read any more leaves the default picture, not an empty tile', async () => {
  const h = await homeWithAssistant('--character', 'default');
  expect(await meetCameraOf(h.home, 'studio', undefined)).toBeDefined();
  const characters = join(h.home, 'characters');
  expect(existsSync(characters)).toBe(true);
  for (const name of readdirSync(characters)) rmSync(join(characters, name), { recursive: true });
  expect(await meetCameraOf(h.home, 'studio', undefined)).toEqual(defaultMeetCamera());
});
