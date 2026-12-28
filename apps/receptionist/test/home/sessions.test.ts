// PANT-3611: a second tab that saw the whole install goes on seeing it after the first one made receptionists; a
// browser paired for some of them still sees only those.
import { expect, it } from 'vitest';
import { createReceptionist, initInstance } from '../../src/core/init.js';
import { createUiSession, extendWholeSessions, listUiSessions } from '../../src/home/token.js';
import type { Slug } from '../../src/store/slug.js';
import { makeHome } from '../store/fixtures.js';

it('gives what was made to every session that reached the whole install, and to no other', () => {
  const home = makeHome();
  const pair = (device: string, ...receptionists: string[]) =>
    createUiSession(home, { receptionists, device, remember: false });
  pair('first tab', 'one', 'two', 'setup-helper');
  pair('second tab', 'one', 'two');
  pair('a phone for one', 'one');
  const first = listUiSessions(home).find(({ device }) => device === 'first tab');
  extendWholeSessions(home, first?.id ?? '', ['one', 'two', 'three', 'setup-helper'], 'setup-helper');
  const reach = Object.fromEntries(listUiSessions(home).map(({ device, receptionists }) => [device, receptionists]));
  expect(reach['first tab']).toEqual(expect.arrayContaining(['one', 'two', 'three']));
  expect(reach['second tab']).toEqual(expect.arrayContaining(['one', 'two', 'three']));
  expect(reach['a phone for one']).toEqual(['one']);
});

// PANT-3650: the terminal, the setup talk and the page all end in `createReceptionist`.
it('gives a receptionist made on any surface to every session that reached the whole install, and to no other', async () => {
  const home = makeHome();
  const slugOf = (name: string) => name as Slug;
  await initInstance(home, { slug: slugOf('one'), brand: 'Example One', blurb: 'One' });
  await createReceptionist(home, { slug: slugOf('two'), brand: 'Example Two', blurb: 'Two' });
  const pair = (device: string, ...receptionists: string[]) =>
    createUiSession(home, { receptionists, device, remember: false });
  pair('whole', 'one', 'two');
  pair('a phone for one', 'one');
  const made = await createReceptionist(home, { slug: slugOf('three'), brand: 'Example Three', blurb: 'Three' });
  expect(made.ok).toBe(true);
  const reach = Object.fromEntries(listUiSessions(home).map(({ device, receptionists }) => [device, receptionists]));
  expect(reach).toEqual({ whole: ['one', 'two', 'three'], 'a phone for one': ['one'] });
});
