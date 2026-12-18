import { expect, it } from 'vitest';
import { loadMeetCameraConfig } from '../../src/adapters/channel/meet-browser/camera.js';
import { CHARACTER_DEFAULT_BACKGROUND } from '../../src/character/format.js';
import { backgroundId, placeImage } from '../../src/character/store.js';
import { solidPng } from '../support/png.js';
import { fakeFlayr, install } from './flayr-fake.js';

const office = {
  id: 'office',
  role: 'background',
  approved: true,
  name: 'Office',
  width: 1280,
  height: 720,
  url: 'https://images.example/office',
  ipCheck: { status: 'pass' },
};
const image = solidPng(1280, 720, [20, 160, 180]);

it('imports only approved unblocked scenes and supplies the selected Office to Meet', async () => {
  const { assets, requests } = fakeFlayr({ '/office': image });
  const rows = [
    { ...office, id: 'blocked', ipCheck: { status: 'block' }, url: 'https://images.example/blocked' },
    { ...office, id: 'draft', approved: false, url: 'https://images.example/draft' },
    { ...office, id: 'small', width: 1279, url: 'https://images.example/small' },
    { ...office, id: 'wrong', width: 1920, url: 'https://images.example/wrong' },
    office,
  ];
  assets.push(...rows);
  const { h, read } = await install();
  const character = read();
  const path = character?.manifest.backgrounds?.office;
  if (!character || !path) throw new Error('Missing Office');
  expect(character.manifest.backgrounds).toEqual({ office: expect.stringMatching(/^backgrounds\/bg-[a-f0-9]+\.png$/) });
  expect(requests.filter((r) => !r.path.startsWith('/api')).map((r) => r.path)).toEqual([
    '/hero',
    '/smile',
    '/wrong',
    '/office',
  ]);
  expect(character.defaultBackground).toBe(CHARACTER_DEFAULT_BACKGROUND);
  expect(placeImage(character, 'background', backgroundId(character, path))).toBe(true);
  expect(loadMeetCameraConfig(h.home, 'studio')?.background).toBe(`data:image/png;base64,${image.toString('base64')}`);
});

it('reviews background changes, rejects a changed preview and falls back after revocation', async () => {
  const { assets, requests, bible } = fakeFlayr({ '/office': image });
  bible.look.palette.push('#abcdef');
  const { read, preview, apply } = await install();
  expect(read()?.manifest.backgrounds).toBeUndefined();
  const row = { ...office };
  assets.push(row);
  await expect(apply()).rejects.toThrow(/Preview/);
  expect(await preview()).toContain('office');
  expect(read()?.manifest.backgrounds).toBeUndefined();
  row.name = '../../Desk View';
  await expect(apply()).rejects.toThrow(/since preview/);
  await preview();
  await apply();
  expect(read()?.manifest.backgrounds).toEqual({
    'desk-view': expect.stringMatching(/^backgrounds\/bg-[a-f0-9]+\.png$/),
  });
  row.approved = false;
  await preview();
  await apply();
  expect(read()?.manifest.backgrounds).toBeUndefined();
  expect(read()?.defaultBackground).toBe('#abcdef');
  expect(requests.every((r) => r.method === 'GET')).toBe(true);
});

it('bounds even failed background downloads', async () => {
  const { assets, requests } = fakeFlayr();
  for (let i = 0; i < 20; i++) {
    const row = { ...office, id: String(i), url: 'https://images.example/html' };
    assets.push(row);
  }
  const { read } = await install();
  expect(read()?.manifest.backgrounds).toBeUndefined();
  expect(requests.filter((r) => r.path === '/html')).toHaveLength(16);
});
