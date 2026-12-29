// PANT-3747: `conversations.people` shows a caller who reached two receptionists of a company once, never joins one
// person over two companies, and never makes a person of withheld numbers; `conversations.find` names the holder of an
// id. Fictional numbers only.
import { describe, expect, it } from 'vitest';
import { type Ask, asking, at, homeAcross, phoneCall } from './across.js';
import { seed } from './fixtures.js';

const CALLER = '+14155550123';
const NEWER = '+14155550177';
interface People {
  people: Array<Record<string, unknown> & { contact_id: string }>;
  total: number;
  withheld: { calls: number; last_at: string | null };
  next: string | null;
  not_read: string[];
}
const people = async (ask: Ask, input: Record<string, unknown> = {}) =>
  (await ask('conversations.people', input)) as People;

async function home() {
  const f = await homeAcross({ front: 'Example Studio', sales: 'example  studio', bikes: 'Sample Bikes' });
  await seed(f, 'front', [
    phoneCall({ id: 'f1', minute: 1, contact: 'ct_a', from: CALLER, name: 'Robin Example' }),
    phoneCall({ id: 'f2', minute: 2, contact: 'ct_w1', from: null }),
    phoneCall({ id: 'f3', minute: 3, contact: 'ct_w2', from: null }),
    phoneCall({ id: 'f4', minute: 4, contact: 'ct_old' }),
  ]);
  await seed(f, 'sales', [
    phoneCall({ id: 's1', minute: 6, contact: 'ct_a', from: NEWER, name: 'R. Example', summary: 'About walnut.' }),
  ]);
  await seed(f, 'bikes', [phoneCall({ id: 'b1', minute: 8, contact: 'ct_a', from: CALLER, name: 'Robin at bikes' })]);
  return f;
}

describe('conversations.people (PANT-3747)', () => {
  it('a caller who reached two receptionists is one row, and withheld calls are nobody', async () => {
    const f = await home();
    const found = await people(asking(f, ['front', 'sales']));
    expect(found.people.map((person) => person.contact_id)).toEqual(['ct_a', 'ct_old']);
    expect(found.total).toBe(2);
    expect(found.people[0]).toEqual({
      contact_id: 'ct_a',
      company: 'Example Studio',
      names: [{ name: 'R. Example' }, { name: 'Robin Example' }],
      caller_number: NEWER,
      listed_as: null,
      calls: 2,
      first_at: at(1),
      last_at: at(6),
      receptionists: ['sales', 'front'],
    });
    // From before numbers were kept: a person without one.
    expect(found.people[1]).toMatchObject({ contact_id: 'ct_old', caller_number: null, names: [], calls: 1 });
    expect(found.withheld).toEqual({ calls: 2, last_at: at(3) });
  });

  it('a person is never joined across two companies, and one out of reach adds nothing to a count', async () => {
    const f = await home();
    const all = await people(asking(f));
    const rows = all.people.filter((person) => person.contact_id === 'ct_a');
    expect(rows.map(({ company, calls }) => [company, calls])).toEqual([
      ['Sample Bikes', 1],
      ['Example Studio', 2],
    ]);
    expect(JSON.stringify(rows[1])).not.toContain('bikes');

    const limited = await people(asking(f, ['front']));
    expect(limited.people.find((person) => person.contact_id === 'ct_a')).toMatchObject({
      calls: 1,
      last_at: at(1),
      caller_number: CALLER,
      receptionists: ['front'],
    });
    expect(JSON.stringify(limited)).not.toMatch(/sales|bikes|R\. Example/);
  });

  it('finds a person by words of any of their calls, and still counts all of them', async () => {
    const f = await home();
    const ask = asking(f, ['front', 'sales']);
    expect((await people(ask, { search: 'walnut' })).people).toMatchObject([{ contact_id: 'ct_a', calls: 2 }]);
    expect(await people(ask, { search: 'nothing like it' })).toMatchObject({ people: [], total: 0 });
  });

  it('pages without a person twice', async () => {
    const f = await homeAcross({ front: 'Example Studio' });
    await seed(
      f,
      'front',
      Array.from({ length: 9 }, (_, n) =>
        phoneCall({ id: `c${n}`, minute: 1 + (n % 2), contact: `ct_${n}`, from: CALLER }),
      ),
    );
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: People = await people(asking(f), { limit: 4, ...(cursor === null ? {} : { cursor }) });
      expect(page.total).toBe(9);
      seen.push(...page.people.map((person) => person.contact_id));
      cursor = page.next;
    } while (cursor !== null);
    expect(seen).toHaveLength(9);
    expect(new Set(seen).size).toBe(9);
  });
});

describe('conversations.find (PANT-3747)', () => {
  it('names the receptionist that holds a call or a message, and nobody for an unknown id', async () => {
    const f = await home();
    const ask = asking(f, undefined, ['read']);
    const held = async (id: string) => ((await ask('conversations.find', { id })) as { held_by: unknown }).held_by;
    expect(await held('s1')).toEqual([{ receptionist: 'sales', kind: 'conversation' }]);
    expect(await held('m-f1')).toEqual([{ receptionist: 'front', kind: 'message' }]);
    expect(await held('nothing')).toEqual([]);
  });
});
