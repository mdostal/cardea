// PANT-3378 (s20-character-library, decision 5): character operations take a library id; for one release a
// receptionist's slug stays an alias for the character that receptionist's own assistant wears. S20.53:
// `character gallery --slug <receptionist>` shows that character, the same as by its id.
import { describe, expect, it } from 'vitest';
import { defaultCharacterDir } from '../../src/character/default.js';
import { importCharacterFromFolder } from '../../src/character/store.js';
import { characterRefField } from '../../src/operations/ops/character-ref.js';
import { settingsHome } from '../settings/helpers.js';

const person = { confirm: async () => true };

async function wearing() {
  const h = await settingsHome();
  await h.add('desk');
  const imported = importCharacterFromFolder(h.home, 'studio', defaultCharacterDir(), {
    adapter: 'default',
    source: 'default',
  });
  if (!imported.ok || imported.character.id === null) throw new Error('import failed');
  const json = async (...argv: string[]) => {
    const r = await h.run([...argv, '--json'], person);
    expect(r.err, argv.join(' ')).toBe('');
    return JSON.parse(r.out) as Record<string, unknown>;
  };
  return { h, id: imported.character.id, json };
}

describe('the slug alias (PANT-3378)', () => {
  it('S20.53: character gallery --slug <receptionist> shows the character its own assistant wears', async () => {
    const { id, json } = await wearing();
    const byId = await json('character', 'gallery', id);
    expect((byId.images as unknown[]).length).toBeGreaterThan(0);
    // Only the slug identifies a wearer. The character's own gallery stays the same.
    const bySlug = await json('character', 'gallery', '--slug', 'studio');
    const { face, ...gallery } = bySlug;
    expect(face).toMatchObject({ assistant: 'studio', chosen: 'picture', drawn: 'picture' });
    expect(gallery).toEqual(byId);
    // The positional takes either form.
    expect(await json('character', 'gallery', 'studio')).toEqual(bySlug);
    // A receptionist wearing none shows none.
    expect(await json('character', 'gallery', '--slug', 'desk')).toMatchObject({ images: [], states: [] });
  });

  it('character show names the character the same either way', async () => {
    const { id, json } = await wearing();
    const bySlug = await json('character', 'show', '--slug', 'studio');
    const byId = await json('character', 'show', id);
    expect(bySlug).toMatchObject({ receptionist: 'studio', id, installed: true, name: 'Doorway' });
    expect(byId).toMatchObject({ receptionist: null, id, installed: true, name: 'Doorway' });
    const { receptionist: _a, ...slugRest } = bySlug;
    const { receptionist: _b, ...idRest } = byId;
    expect(slugRest).toEqual(idRest);
  });

  it('routes a typed name to the id or the slug field, and refuses both or neither', async () => {
    expect(characterRefField('default')).toBe('id');
    expect(characterRefField('chr_0123456789abcdef')).toBe('id');
    expect(characterRefField('studio')).toBe('slug');
    const { h, id } = await wearing();
    const neither = await h.run(['character', 'show'], person);
    expect(neither.code).toBe(1);
    const both = await h.run(['character', 'show', id, '--slug', 'studio'], person);
    expect(both.code).toBe(1);
  });

  it('PANT-3708: --answering shows the face of the assistant that answers for the receptionist', async () => {
    const { h, id, json } = await wearing();
    await h.run(['assistants', 'set', 'ada', '--name', 'Ada', '--character', id], person);
    await h.run(['roles', 'assign', 'desk', '--audience', 'outside', '--default', 'ada'], person);
    // The desk wears nothing itself; a talk with it is with Ada, so it shows Ada's face and Ada's choice of it.
    expect(await json('character', 'gallery', '--slug', 'desk')).toMatchObject({ images: [] });
    const { face, ...gallery } = await json('character', 'gallery', '--slug', 'desk', '--answering');
    expect(face).toMatchObject({ assistant: 'ada' });
    expect(gallery).toEqual(await json('character', 'gallery', id));
    // A receptionist nobody else answers for keeps its own.
    expect(await json('character', 'gallery', '--slug', 'studio', '--answering')).toEqual(
      await json('character', 'gallery', '--slug', 'studio'),
    );
    // An assistant with no face shows none, not the receptionist's old one.
    await h.run(['assistants', 'set', 'bo', '--name', 'Bo'], person);
    await h.run(['roles', 'assign', 'studio', '--audience', 'outside', '--default', 'bo'], person);
    expect(await json('character', 'gallery', '--slug', 'studio', '--answering')).toMatchObject({ images: [] });
  });
});
