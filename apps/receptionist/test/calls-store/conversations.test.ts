// PANT-3747: `conversations.list` over several receptionists: one merged page after another with no row twice while
// calls arrive, counts that equal the rows, one broken file named and not in the way, the wall of a limited caller,
// and nothing sensitive without `read_sensitive`. Fictional numbers only.
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { withRegistry } from '../../src/assistants/store.js';
import { deletePerson } from '../../src/data-handling/person.js';
import type { Slug } from '../../src/store/slug.js';
import { receptionistDbPath } from '../store/fixtures.js';
import { type Ask, asking, at, homeAcross, missedCall, phoneCall } from './across.js';
import { facts, seed } from './fixtures.js';

const CALLER = '+14155550123';
interface Listed {
  conversations: Array<Record<string, unknown> & { id: string; receptionist: string; type: string }>;
  counts: Record<string, number>;
  next: string | null;
  not_read: string[];
  sensitive_withheld: boolean;
}
const list = async (ask: Ask, input: Record<string, unknown> = {}) =>
  (await ask('conversations.list', input)) as Listed;
const ids = (page: Listed) => page.conversations.map(({ id }) => id);
const refusal = async (made: Promise<unknown>) =>
  String(((await made.then(() => undefined).catch((error: unknown) => error)) as Error)?.message);

async function threeDesks() {
  const f = await homeAcross({ front: 'Example Studio', sales: 'Example Studio', bikes: 'Sample Bikes' });
  await seed(f, 'front', [
    phoneCall({ id: 'f1', minute: 1, contact: 'ct_a', from: CALLER, line: 'ln_a', name: 'Robin Example' }),
    phoneCall({ id: 'f2', minute: 5, contact: 'ct_b', from: null, line: 'ln_a' }),
  ]);
  await seed(f, 'sales', [
    phoneCall({ id: 's1', minute: 3, contact: 'ct_a', from: CALLER, line: 'ln_b', summary: 'Asked about walnut.' }),
    { ...phoneCall({ id: 's2', minute: 5, contact: 'ct_t' }), facts: facts({ channelId: 'channel.console' }) },
    { ...phoneCall({ id: 's3', minute: 4, contact: 'ct_c' }), facts: facts({ channelId: 'channel.chat' }) },
  ]);
  await missedCall(f, 'bikes', 'b1', 5, 'ct_d');
  return f;
}

describe('conversations.list (PANT-3747)', () => {
  it('merges every receptionist newest first, names each row, and counts what the rows show', async () => {
    const f = await threeDesks();
    const ask = asking(f);
    const page = await list(ask);
    // Of one moment: by receptionist, so bikes before front.
    expect(ids(page)).toEqual(['b1', 'f2', 's3', 's1', 'f1']);
    expect(page.conversations.map(({ receptionist, type }) => `${receptionist} ${type}`)).toEqual([
      'bikes call',
      'front call',
      'sales typed',
      'sales call',
      'front call',
    ]);
    expect(page).toMatchObject({ next: null, not_read: [], sensitive_withheld: false });
    expect(page.counts).toEqual({
      all: 5,
      call: 4,
      missed: 1,
      message: 1,
      meeting: 0,
      typed: 1,
      test: 1,
      spam: 0,
      archived: 0,
    });
    expect(page.conversations.at(-1)).toMatchObject({
      caller_name: 'Robin Example',
      caller_number: CALLER,
      number_withheld: false,
      line_id: 'ln_a',
    });
    expect(page.conversations[1]).toMatchObject({ caller_number: null, number_withheld: true });
    // A conversation that is no phone call, like a call from before, says neither.
    expect(page.conversations[2]).toMatchObject({ caller_number: null, number_withheld: null, line_id: null });

    for (const kind of ['call', 'missed', 'message', 'typed', 'test'] as const) {
      const only = await list(ask, { types: [kind] });
      expect(only.conversations, kind).toHaveLength(page.counts[kind] ?? -1);
      expect(only.counts, kind).toEqual(page.counts);
    }
    expect(ids(await list(ask, { slugs: ['sales'] }))).toEqual(['s3', 's1']);
    expect(ids(await list(ask, { since: at(3), until: at(5) }))).toEqual(['s3', 's1']);
  });

  it('searches names, words and a number however it is typed, and the counts follow', async () => {
    const f = await threeDesks();
    const ask = asking(f);
    const found = async (search: string) => ids(await list(ask, { search }));
    expect(await found('robin')).toEqual(['f1']);
    expect(await found('walnut')).toEqual(['s1']);
    expect(await found('(415) 555-0123')).toEqual(['s1', 'f1']);
    expect(await found('100%')).toEqual([]);
    expect((await list(ask, { search: 'walnut' })).counts).toMatchObject({ all: 1, call: 1, typed: 0 });
  });

  it('gives no row twice and misses none of the old ones while calls arrive between pages', async () => {
    const f = await homeAcross({ front: 'Example Studio', sales: 'Example Studio' });
    // Many calls of the very same moments, in both files.
    const calls = (name: string) =>
      Array.from({ length: 20 }, (_, n) =>
        phoneCall({ id: `${name}-${n}`, minute: 10 + (n % 3), contact: `ct_${n}`, from: CALLER }),
      );
    for (const name of ['front', 'sales']) await seed(f, name, calls(name));
    const ask = asking(f);
    const seen: string[] = [];
    let cursor: string | null = null;
    let round = 0;
    do {
      const page: Listed = await list(ask, { limit: 7, ...(cursor === null ? {} : { cursor }) });
      seen.push(...ids(page));
      cursor = page.next;
      const name = round % 2 === 0 ? 'front' : 'sales';
      await seed(f, name, [phoneCall({ id: `new-${round}`, minute: 30 + round, contact: 'ct_new', from: CALLER })]);
      round += 1;
    } while (cursor !== null);
    expect(seen).toHaveLength(40);
    expect(new Set(seen)).toEqual(new Set(['front', 'sales'].flatMap((name) => calls(name).map((c) => c.callId))));

    expect(await refusal(list(ask, { cursor: 'bm90IGEgY3Vyc29y' }))).toContain('page cursor');
  });

  it('one broken file gives the others, and is named in not_read', async () => {
    const f = await homeAcross({ front: 'Example Studio', broken: 'Example Studio' });
    await seed(f, 'front', [phoneCall({ id: 'f1', minute: 1, contact: 'ct_a', from: CALLER })]);
    writeFileSync(receptionistDbPath(f.home, 'broken'), 'this is no database');
    const ask = asking(f);
    const page = await list(ask);
    expect(ids(page)).toEqual(['f1']);
    expect(page.not_read).toEqual(['broken']);
    expect(page.counts.all).toBe(1);
    expect(await ask('conversations.people', {})).toMatchObject({ total: 1, not_read: ['broken'] });
    expect(await ask('conversations.find', { id: 'f1' })).toEqual({
      held_by: [{ receptionist: 'front', kind: 'conversation' }],
      not_read: ['broken'],
    });
  });

  it('without read_sensitive gives no name, number or text, and refuses the search', async () => {
    const f = await threeDesks();
    const ask = asking(f, undefined, ['read']);
    const page = await list(ask);
    expect(page.sensitive_withheld).toBe(true);
    expect(page.conversations).toHaveLength(5);
    const text = JSON.stringify(page);
    for (const hidden of ['Robin', '415', 'walnut', 'call back']) expect(text).not.toContain(hidden);
    expect(await refusal(list(ask, { search: '415' }))).toContain('read_sensitive');
    expect(await refusal(ask('conversations.people', {}))).toContain('is forbidden for this token');
  });

  it('a receptionist out of reach is refused as if it did not exist, and is in no row, count or answer', async () => {
    const f = await threeDesks();
    const ask = asking(f, ['front']);
    const page = await list(ask);
    expect(ids(page)).toEqual(['f2', 'f1']);
    expect(page.counts).toMatchObject({ all: 2, typed: 0, test: 0 });
    for (const operation of ['conversations.list', 'conversations.people']) {
      const out = await refusal(ask(operation, { slugs: ['bikes'] }));
      const unknown = await refusal(ask(operation, { slugs: ['nobody'] }));
      expect(out).toBe(unknown.replace('nobody', 'bikes'));
      expect(out).toContain('There is no receptionist bikes');
    }
    expect(await ask('conversations.find', { id: 'b1' })).toEqual({ held_by: [], not_read: [] });
  });

  it('a call made to a line is still found by that line after the line moved', async () => {
    const f = await homeAcross({ front: 'Example Studio', sales: 'Example Studio' });
    const number = '+14155550103';
    const line = async () =>
      withRegistry(f.home, async (store) =>
        store.get<{ line_id: string }>('select line_id from phone_lines where number = ?', [number]),
      );
    await withRegistry(f.home, (store) =>
      store.run(
        `insert into phone_lines (number, account_id, target_id, carrier, channel, provider_id, route)
           select ?, id, id, 'numbers.plivo', 'channel.phone-plivo', '14155550103', 'route-1' from receptionists where slug = 'front'`,
        [number],
      ),
    );
    const id = (await line())?.line_id as string;
    expect(id).toMatch(/^ln_[0-9a-f]+$/);
    await seed(f, 'front', [phoneCall({ id: 'before', minute: 1, contact: 'ct_a', from: CALLER, line: id })]);
    await withRegistry(f.home, (store) =>
      store.run(`update phone_lines set target_id = (select id from receptionists where slug = 'sales')`),
    );
    expect((await line())?.line_id).toBe(id);
    await seed(f, 'sales', [phoneCall({ id: 'after', minute: 2, contact: 'ct_a', from: CALLER, line: id })]);
    const ask = asking(f);
    expect(ids(await list(ask, { line: id }))).toEqual(['after', 'before']);
    expect(ids(await list(ask, { line: 'ln_other' }))).toEqual([]);
  });

  it('calls.list keeps every field it had', async () => {
    const f = await threeDesks();
    const store = await f.stores.get(f.slugs.front as Slug);
    expect(store.slug).toBe('front');
    const { calls } = (await asking(f)('calls.list', { slug: 'front' })) as {
      calls: Record<string, unknown>[];
    };
    expect(calls.map(({ id }) => id)).toEqual(['f2', 'f1']);
    for (const field of ['started_at', 'ended_at', 'channel_id', 'caller_name', 'listed_as', 'about', 'missed']) {
      expect(calls[0], field).toHaveProperty(field);
    }
    expect(calls[0]).toMatchObject({ caller_number: null, number_withheld: true, line_id: 'ln_a' });
  });
});

describe('marking and archiving conversations (PANT-4926)', () => {
  it('lists a spam or test one only under its type and an archived one only under archived, and counts them', async () => {
    const f = await threeDesks();
    const ask = asking(f);
    const mark = (id: string, label: string, slug = 'front') => ask('calls.label', { slug, id, label });
    const archive = (id: string, undo = false, slug = 'front') => ask('calls.archive', { slug, id, undo });

    expect(await mark('f2', 'spam')).toEqual({
      call_id: 'f2',
      label: 'spam',
      archived: false,
      archived_at: null,
      changed: true,
    });
    expect(await mark('f2', 'spam')).toMatchObject({ changed: false });
    expect(await archive('s1', false, 'sales')).toMatchObject({ call_id: 's1', archived: true, changed: true });

    const page = await list(ask);
    expect(ids(page)).toEqual(['b1', 's3', 'f1']);
    expect(page.counts).toMatchObject({ all: 3, call: 2, spam: 1, archived: 1, test: 1 });
    const spam = await list(ask, { types: ['spam'] });
    expect(ids(spam)).toEqual(['f2']);
    expect(spam.conversations[0]).toMatchObject({ type: 'spam', label: 'spam', archived_at: null });
    const archived = await list(ask, { types: ['archived'] });
    expect(ids(archived)).toEqual(['s1']);
    expect(archived.conversations[0]).toMatchObject({ type: 'call', label: null, archived_at: expect.any(String) });
    // An archived one stays out of its own type; asked for both, it is there.
    expect(ids(await list(ask, { types: ['call'] }))).toEqual(['b1', 'f1']);
    expect(ids(await list(ask, { types: ['call', 'archived'] }))).toEqual(['b1', 's1', 'f1']);

    // Marking real changes nothing of where a call is listed; a typed one marked test moves to the tests.
    await mark('f1', 'real');
    await mark('s3', 'test', 'sales');
    expect(ids(await list(ask))).toEqual(['b1', 'f1']);
    expect(ids(await list(ask, { types: ['test'] }))).toEqual(['s2', 's3']);

    // Undone, everything is back where it was; nothing was deleted.
    await mark('f2', 'none');
    await mark('f1', 'none');
    await mark('s3', 'none', 'sales');
    expect(await archive('s1', true, 'sales')).toMatchObject({ archived: false, archived_at: null, changed: true });
    const back = await list(ask);
    expect(ids(back)).toEqual(['b1', 'f2', 's3', 's1', 'f1']);
    expect(back.counts).toMatchObject({ all: 5, spam: 0, archived: 0 });
    expect(await (await f.stores.get(f.slugs.front as Slug)).get('select count(*) as n from call_labels')).toEqual({
      n: 0,
    });
  });

  it('keeps the first archive time, refuses an unknown call or label, and goes with a deleted call', async () => {
    const f = await threeDesks();
    const ask = asking(f);
    const first = (await ask('calls.archive', { slug: 'front', id: 'f1' })) as { archived_at: string };
    expect(await ask('calls.archive', { slug: 'front', id: 'f1' })).toMatchObject({
      archived_at: first.archived_at,
      changed: false,
    });
    // Marking an archived one keeps it archived.
    expect(await ask('calls.label', { slug: 'front', id: 'f1', label: 'test' })).toMatchObject({
      label: 'test',
      archived: true,
    });
    expect(await refusal(ask('calls.label', { slug: 'front', id: 'nope', label: 'spam' }))).toMatch(/No such call/);
    expect(await refusal(ask('calls.archive', { slug: 'sales', id: 'f1' }))).toMatch(/No such call/);
    expect(await refusal(ask('calls.label', { slug: 'front', id: 'f1', label: 'junk' }))).not.toBe('undefined');

    const store = await f.stores.get(f.slugs.front as Slug);
    // Forgetting the caller deletes the call, and its mark goes with it.
    await store.transaction((tx) =>
      deletePerson(
        tx,
        'salt-for-the-test',
        { contactIds: ['ct_a'], nodeIds: [], localNodeIds: [], organisers: [] },
        async () => undefined,
      ),
    );
    expect(await store.get('select count(*) as n from call_labels')).toEqual({ n: 0 });
  });

  it('needs the write scope', async () => {
    const f = await threeDesks();
    const reader = asking(f, undefined, ['read', 'read_sensitive']);
    expect(await refusal(reader('calls.archive', { slug: 'front', id: 'f1' }))).not.toBe('undefined');
    expect(ids(await list(asking(f)))).toContain('f1');
  });
});
