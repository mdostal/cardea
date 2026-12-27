// PANT-3656: a Flayr personality comes over part by part, whole; what an older release reads still says who the
// character is; and a refresh brings a character imported before up to date.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { CHARACTER_CAPS } from '../../src/character/format.js';
import { MANNER_CAPS, MANNER_FILE } from '../../src/character/manner.js';
import { MANNER } from '../support/manner.js';
import { fakeFlayr, install } from './flayr-fake.js';

const FULL = {
  traits: MANNER.traits,
  humor: MANNER.humor,
  treatsAudience: MANNER.treats_people,
  catchphrases: MANNER.catchphrases,
  exampleExchanges: MANNER.examples.map(({ said, answer }) => ({ user: said, character: answer })),
};

it('keeps traits, humour, audience, catchphrases and examples whole, each in its own field', async () => {
  const { bible } = fakeFlayr();
  Object.assign(bible.identity, { oneLiner: 'Minds the pond and the phone.' });
  Object.assign(bible.personality, FULL);
  const { read } = await install();
  expect(read()?.manner).toEqual(MANNER);
  // What an older release reads: a tone, a bio and sample lines, with nothing of the manner squeezed in.
  expect(read()?.manifest.persona).toEqual({
    tone: 'warm',
    bio: 'Minds the pond and the phone.',
    sample_lines: ['Hello'],
    boundaries: ['No quotes'],
  });
});

it('keeps a personality at the largest size Flayr allows, and cuts no older field inside a word', async () => {
  const { bible } = fakeFlayr();
  const long = `${'A dry remark about ducks. '.repeat(115)}`.trim();
  expect(long.length).toBeGreaterThan(2900);
  const traits = Array.from({ length: MANNER_CAPS.traits }, (_, i) => `${i} ${'steady '.repeat(40)}`.trim());
  Object.assign(bible.identity, { toneWords: Array(16).fill('unhurried and plain') });
  Object.assign(bible.personality, { ...FULL, humor: long, treatsAudience: long, traits });
  const { read } = await install();
  expect(read()?.manner).toMatchObject({ humor: long, treats_people: long, traits });
  const { tone = '', bio = '' } = read()?.manifest.persona ?? {};
  expect(tone).toBe(Array(5).fill('unhurried and plain').join(', '));
  expect(bio).toBe(traits[0]);
  expect(bio.length).toBeLessThanOrEqual(CHARACTER_CAPS.bio);
});

it.each([
  ['missing', undefined],
  ['null', null],
  ['a text', 'hello'],
  ['of another shape', [{ q: 'a' }, 7, null, { user: 'only one side' }, { user: 'Hi', character: '  ' }]],
])('examples that are %s never fail the import', async (_what, exampleExchanges) => {
  const { bible } = fakeFlayr();
  Object.assign(bible.personality, { ...FULL, exampleExchanges });
  const { read } = await install();
  const { examples: _examples, ...rest } = MANNER;
  expect(read()?.manner).toEqual(rest);
});

it('a refresh gives a character brought in before the new parts', async () => {
  const { bible } = fakeFlayr();
  Object.assign(bible.personality, FULL);
  const { read, preview, apply } = await install();
  // As an older release stored it: the same package without the file.
  rmSync(join(read()?.dir ?? '', MANNER_FILE));
  expect(read()?.manner).toBeUndefined();
  const shown = await preview();
  expect(shown).toMatch(/manner {2}null/);
  expect(shown).toContain('Quack on, my friend!');
  expect(await apply()).toMatchObject({ changed: ['manner'] });
  expect(read()?.manner).toEqual(MANNER);
  expect(await preview()).toBe('No changes.');
});
