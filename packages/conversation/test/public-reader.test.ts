// R0.8, B5.18: every consumer reads an adapter's public entries through the
// guarded reader, which fetches the memory per request, strict-parses each
// entry, strips extra fields, clones and freezes, and fails closed.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MemoryCapability } from '../src/index.js';
import { PUBLIC_READER_TIMEOUT_MS } from '../src/memory/public-reader.js';
import { guardedPublicReader, type PublicEntry, type PublicKnowledgeReader } from '../src/public.js';

const faq: PublicEntry = {
  id: 'faq-hours',
  kind: 'faq',
  title: 'Opening hours',
  body: 'Open on weekdays.',
  updated_at: '2026-01-15',
};
const offer: PublicEntry = {
  id: 'offer-intro',
  kind: 'offer',
  title: 'Intro call',
  body: 'A free first call.',
  updated_at: '2026-02-01',
};

/** A memory whose public reader is the given one; every other method is unused here. */
function memoryWith(reader: PublicKnowledgeReader): MemoryCapability {
  const unused = (): never => {
    throw new Error('not used by the public reader');
  };
  return { put: unused, get: unused, entry: unused, public: () => reader, features: unused };
}

/** A memory whose reader answers `list` with `entries` (any shape) and `get` by id. */
function memoryListing(entries: unknown): MemoryCapability {
  return memoryWith({
    list: async () => entries as never,
    get: async (id: string) => (entries as { id?: unknown }[]).find((item) => item?.id === id) as never,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('B5.18 guarded public reader', () => {
  it('search is guarded like the rest: checked, cut to the limit, empty without one', async () => {
    const asked: unknown[] = [];
    const many = Array.from({ length: 9 }, (_, n) => ({ ...faq, id: `faq-${n}` }));
    const reader = guardedPublicReader(async () =>
      memoryWith({
        list: async () => [],
        get: async () => undefined,
        search: async (query, opts) => {
          asked.push([query, opts]);
          return [{ ...faq, kind: 'secret' }, { ...offer, internal_score: 9 }, ...many] as never;
        },
      }),
    );
    const hits = await reader.search('open', { limit: 2 });
    expect(hits).toEqual([offer, many[0]]);
    expect(Object.isFrozen(hits[0])).toBe(true);
    expect(await reader.search('open', { limit: 500 })).toHaveLength(5);
    expect(await reader.search('open', { limit: Number.NaN })).toHaveLength(5);
    expect(asked).toEqual([
      ['open', { limit: 2 }],
      ['open', { limit: 5 }],
      ['open', { limit: 5 }],
    ]);

    expect(await guardedPublicReader(async () => memoryListing([faq])).search('open')).toEqual([]);
    const failing = guardedPublicReader(async () => {
      throw new Error('gone');
    });
    expect(await failing.search('open')).toEqual([]);
  });

  it('bad entry is dropped, not the whole read', async () => {
    const malformed = [
      { ...faq, id: 'Bad Id!' },
      { ...faq, id: 'too-long', title: 'x'.repeat(201) },
      { ...faq, id: 'bad-kind', kind: 'secret' },
      { ...faq, id: 'bad-date', updated_at: 'yesterday' },
      { id: 'missing-fields' },
      'not an object',
      null,
      [faq],
    ];
    const reader = guardedPublicReader(async () => memoryListing([faq, ...malformed, offer]));
    expect(await reader.list()).toEqual([faq, offer]);
    expect(await reader.get('faq-hours')).toEqual(faq);
    expect(await reader.get('bad-kind')).toBeUndefined();
  });

  it('strips extra fields', async () => {
    const hostile = { ...faq, contact: '+1 303 555 0100', provenance: 'private', toJSON: () => 'leak' };
    const reader = guardedPublicReader(async () => memoryListing([hostile]));
    const [entry] = await reader.list();
    expect(Object.keys(entry ?? {}).sort()).toEqual(['body', 'id', 'kind', 'title', 'updated_at']);
    expect(entry).toEqual(faq);
    expect(Object.keys((await reader.get('faq-hours')) ?? {}).sort()).toEqual([
      'body',
      'id',
      'kind',
      'title',
      'updated_at',
    ]);
  });

  it('ignores getters, inherited fields and a get answer for another id', async () => {
    let calls = 0;
    const withGetter = {
      ...faq,
      get title() {
        calls += 1;
        return 'changes every read';
      },
    };
    const inherited = Object.create({ ...offer });
    const reader = guardedPublicReader(async () =>
      memoryWith({ list: async () => [withGetter, inherited], get: async () => ({ ...offer }) }),
    );
    expect(await reader.list()).toEqual([]);
    expect(calls).toBe(0);
    expect(await reader.get('faq-hours')).toBeUndefined();
  });

  it('throw or timeout yields an empty reader', async () => {
    const throwing = guardedPublicReader(async () =>
      memoryWith({
        list: async () => {
          throw new Error('adapter down');
        },
        get: () => {
          throw new Error('adapter down');
        },
      }),
    );
    expect(await throwing.list()).toEqual([]);
    expect(await throwing.get('faq-hours')).toBeUndefined();

    const failingMemory = guardedPublicReader(async () => {
      throw new Error('no memory');
    });
    expect(await failingMemory.list()).toEqual([]);
    expect(await failingMemory.get('faq-hours')).toBeUndefined();

    const noMemory = guardedPublicReader(async () => undefined);
    expect(await noMemory.list()).toEqual([]);
    expect(await noMemory.get('faq-hours')).toBeUndefined();

    const notAnArray = guardedPublicReader(async () =>
      memoryWith({ list: async () => faq as never, get: async () => undefined }),
    );
    expect(await notAnArray.list()).toEqual([]);

    expect(PUBLIC_READER_TIMEOUT_MS).toBe(2000);
    vi.useFakeTimers();
    const never = new Promise<never>(() => {});
    const silent = guardedPublicReader(async () => memoryWith({ list: () => never, get: () => never }));
    const listed = silent.list();
    const got = silent.get('faq-hours');
    const hungMemory = guardedPublicReader(() => never).list();
    await vi.advanceTimersByTimeAsync(PUBLIC_READER_TIMEOUT_MS - 1);
    let settled = false;
    void listed.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await listed).toEqual([]);
    expect(await got).toBeUndefined();
    expect(await hungMemory).toEqual([]);
  });

  it('entries are cloned and frozen', async () => {
    const stored = [{ ...faq }];
    const reader = guardedPublicReader(async () => memoryListing(stored));
    const list = await reader.list();
    const [entry] = list;
    expect(Object.isFrozen(list)).toBe(true);
    expect(Object.isFrozen(entry)).toBe(true);
    expect(entry).not.toBe(stored[0]);
    expect(() => {
      (entry as { title: string }).title = 'changed';
    }).toThrow(TypeError);
    // Changing what the adapter returned does not change what was read, and the other way round.
    (stored[0] as { title: string }).title = 'adapter changed';
    expect(entry?.title).toBe('Opening hours');
    const single = await reader.get('faq-hours');
    expect(Object.isFrozen(single)).toBe(true);
    expect(single).not.toBe(stored[0]);
    expect(Object.isFrozen(reader)).toBe(true);
  });

  it('never holds a reader from startup', async () => {
    let current: MemoryCapability | undefined = memoryListing([faq]);
    const getMemory = vi.fn(async () => current);
    const reader = guardedPublicReader(getMemory);
    expect(getMemory).not.toHaveBeenCalled();

    expect(await reader.list()).toEqual([faq]);
    current = memoryListing([offer]);
    expect(await reader.list()).toEqual([offer]);
    expect(await reader.get('faq-hours')).toBeUndefined();
    current = undefined;
    // A missing memory answers empty, never the previous adapter's entries.
    expect(await reader.list()).toEqual([]);
    expect(getMemory).toHaveBeenCalledTimes(4);
  });

  it('drops a repeated id', async () => {
    const reader = guardedPublicReader(async () => memoryListing([faq, { ...faq, title: 'Second copy' }]));
    expect(await reader.list()).toEqual([faq]);
  });
});
