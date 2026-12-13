import type { MemoryCapability } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { faq, hostile, other, running } from './fixtures.js';

function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('R0.8 guarded memory swap (B5.12)', () => {
  it('drains an in-flight read and finishes disposal before serving the replacement', async () => {
    const entered = latch(),
      release = latch(),
      retiring = latch(),
      disposed = latch();
    const events: string[] = [];
    const { studio, annex, swap } = await running({
      ...other,
      async create(scope, settings) {
        const memory = (await other.create(scope, settings)) as MemoryCapability;
        return {
          ...memory,
          public: () => ({
            ...memory.public(),
            async list() {
              entered.resolve();
              await release.promise;
              events.push('read');
              return [faq];
            },
          }),
          async dispose() {
            events.push('disposing');
            retiring.resolve();
            await disposed.promise;
            events.push('disposed');
          },
        };
      },
    });
    const reader = studio.public();
    await swap('memory.other');
    const first = reader.list();
    await entered.promise;
    await swap('memory.builtin');
    const next = reader.list().then((result) => {
      events.push('replacement');
      return result;
    });
    await annex.get('independent');
    expect(events).toEqual([]);
    release.resolve();
    expect(await first).toEqual([faq]);
    await retiring.promise;
    await annex.get('independent');
    expect(events).toEqual(['read', 'disposing']);
    disposed.resolve();
    expect(await next).toEqual([]);
    expect(events).toEqual(['read', 'disposing', 'disposed', 'replacement']);
  });
  it('fails closed on failed creation or no selection and never returns the previous data', async () => {
    const { studio, swap } = await running({
      ...other,
      async create() {
        throw new Error('offline');
      },
    });
    const reader = studio.public();
    await studio.put('hours', faq, { visibility: 'public', provenance: 'operator' });
    expect(await reader.list()).toEqual([faq]);
    for (const id of ['memory.other', 'none']) {
      await swap(id);
      expect(await reader.list()).toEqual([]);
      expect(await reader.get('hours')).toBeUndefined();
      await expect(studio.put('hours', 'wrong')).rejects.toThrow();
    }
    await swap('memory.builtin');
    expect(await studio.get('hours')).toEqual(faq);
  });
  it('strips extra fields, and a tampered visibility never changes what callers hear', async () => {
    const { studio, swap, tamperVisibility } = await running(hostile);
    const reader = studio.public();
    await studio.put('hours', faq, { visibility: 'public', provenance: 'operator' });
    expect(await reader.list()).toEqual([faq]);
    await tamperVisibility();
    // Callers read only the projection the graph keeps, never the tampered record (PANT-2372).
    expect(await reader.list()).toEqual([faq]);
    await swap('memory.other');
    expect(await reader.list()).toEqual([faq]);
    expect(await reader.get('hours')).toEqual(faq);
  });
});
