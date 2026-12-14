import { describe, expect, it, vi } from 'vitest';
import { hasWaitingMemory, openCallerCards, startCardRetries } from '../../src/core/caller-cards.js';
import type { Slug } from '../../src/store/slug.js';
import { cardRig } from '../calls/card-rig.js';

const AT = '2026-03-01T10:00:00.000Z';

describe('card updates an earlier run left waiting (M6.14)', () => {
  it('are tried once at start, only for a receptionist that has some, and one that fails does not stop the others', async () => {
    const opened: string[] = [];
    const warn = vi.fn();
    const retries = startCardRetries({
      receptionists: ['broken', 'nothing', 'waiting'] as Slug[],
      waiting: async (slug) => {
        if (slug === 'broken') throw new Error('its file cannot be read');
        return slug === 'waiting';
      },
      open: async (slug) => ({
        resume: async () => void opened.push(`resume ${slug}`),
        close: async () => void opened.push(`close ${slug}`),
      }),
      log: { warn },
    });
    await vi.waitFor(() => expect(opened).toEqual(['resume waiting', 'close waiting']));
    expect(warn).toHaveBeenCalledTimes(1);
    await retries.stop();
  });

  it('a receptionist without a usable model keeps its card and says so without a word of the call', async () => {
    const r = await cardRig();
    expect(await hasWaitingMemory(r.home, r.slug)).toBe(false);
    await r.ended(1, { endedAt: AT, said: 'My zirconquartz is late.' });
    expect(await hasWaitingMemory(r.home, r.slug)).toBe(true);
    const warnings: string[] = [];
    const cards = await openCallerCards(r.mechanism, r.home, r.slug, {
      warn: (error, message) => warnings.push(`${message}: ${String(error)}`),
    });
    await cards.resume();
    await cards.close();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('has no usable model');
    expect(warnings[0]).not.toContain('zirconquartz');
    expect(await r.card()).toBeUndefined();
  });
});
