import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { fakeFlayr, install, KEY } from './flayr-fake.js';

it('S9.10 lists two characters by name and installs the selected one', async () => {
  fakeFlayr();
  const { read, h, ask, shown, result } = await install();
  expect(ask.mock.calls.find(([field]) => field.name === 'character.flayr.character_id')?.[0].choices).toEqual([
    '1. Example One',
    '2. Example Two',
  ]);
  expect(read()).toMatchObject({
    source: { adapter: 'character.flayr', source: 'two' },
    manifest: {
      name: 'Example Desk',
      persona: { tone: 'warm', bio: 'kind' },
      voice: { model: 'example-model', voice: 'first', instructions: 'Calm' },
      palette: { primary: '#123456', accent: '#abcdef' },
      states: { idle: 'idle.png' },
      expressions: ['expression-1.png'],
    },
    manner: { traits: ['kind'], humor: 'dry' },
  });
  expect(readFileSync(join(h.home, 'secrets.env'), 'utf8')).toContain(KEY);
  expect(JSON.stringify([result, shown, read(), await h.settings('studio'), await h.audit('studio')])).not.toContain(
    KEY,
  );
});

it('places all eight approved conversation faces without manual mapping', async () => {
  const { assets } = fakeFlayr();
  const names = ['idle', 'listening', 'thinking', 'speaking', 'pleased', 'sorry', 'confused', 'goodbye'];
  const face = (state: string) => ({
    role: 'expression',
    canonical: 'expression',
    state,
    approved: true,
    url: `https://images.example/${state}`,
  });
  assets.push({ ...face('idle'), approved: false }, ...names.map(face), face('idle'), face('custom'));
  const { read } = await install();
  expect(read()?.manifest.states).toEqual(
    Object.fromEntries(names.map((name, i) => [name, `expression-${i + 2}.png`])),
  );
});

it('PANT-2872 imports from a single /export manifest with top-level wiki and tagged states', async () => {
  const { routes, requests, assets } = fakeFlayr();
  (routes['/api/v2/characters/two/export'] as Record<string, unknown>).wiki = [
    { slug: 'lore', title: 'Lore', content: 'Lives on a sunny hill.' },
  ];
  assets.push({
    role: 'expression',
    approved: true,
    url: 'https://images.example/listening',
    tags: ['role:expression', 'state:listening'],
  } as (typeof assets)[number]);
  const { read } = await install();
  const apiPaths = requests.filter((r) => r.path.startsWith('/api/')).map((r) => r.path);
  expect(apiPaths).toEqual(['/api/v2/characters?status=all', '/api/v2/characters/two/export']);
  expect(read()?.manifest.states.listening).toBe('expression-2.png');
  expect(read()?.manifest.wiki).toEqual([{ slug: 'lore', title: 'Lore', path: 'wiki/lore.md' }]);
});
