// M6.20, M6.21 and M6.23: earlier conversations found while the caller is talking. Invented text only.
import { REMEMBERED_MAX_CHARS } from '@cardea/conversation';
import { describe, expect, it, vi } from 'vitest';
import { hasUnindexed } from '../../src/calls/recall-index.js';
import { openCallerCards } from '../../src/core/caller-cards.js';
import type { ConversationEvent } from '../../src/events/types.js';
import { memoryTexts, sharedMemoryRig } from '../channels/shared-memory/rig.js';
import { type CardRig, cardRig } from './card-rig.js';

type Rig = Awaited<ReturnType<typeof sharedMemoryRig>>;

const EARLIER = 'earlier conversation with this caller,';

/** One whole call; waits until it can be searched. */
async function finished(r: Rig, said: readonly string[]): Promise<string> {
  const call = await r.call();
  for (const text of said) await call.say(text);
  await call.hangUp();
  await vi.waitFor(async () => expect(await r.read(hasUnindexed)).toBe(false));
  r.time.elapse(24 * 60 * 60_000);
  return call.sessionId;
}

/** What the model was given from memory for the last thing said. */
const given = (r: Rig): string[] => memoryTexts(r.model.requests.at(-1));
const passages = (r: Rig): string[] => given(r).filter((text) => text.startsWith(EARLIER));

const skippedEvents = (r: Rig): ConversationEvent[] => {
  const events: ConversationEvent[] = [];
  r.bus.subscribeAll((event) => {
    if (event.type === 'memory.skipped') events.push(event as ConversationEvent);
  });
  return events;
};

describe('M6.20 a question about a call from long ago', () => {
  it('brings the passage of the third of 40 calls, on the phone and in a chat', async () => {
    const r = await sharedMemoryRig();
    for (let n = 1; n <= 40; n++) {
      await finished(r, [
        n === 3 ? 'My order number for the walnut desk is 4711.' : `I am calling about the weather on day ${n}.`,
      ]);
    }
    const call = await r.call();
    await call.say('Hello?');
    expect(passages(r).join()).not.toContain('4711');
    await call.say('What was the order number of my walnut desk again?');
    const found = passages(r);
    expect(found.filter((text) => text.includes('Caller: My order number for the walnut desk is 4711.'))).toHaveLength(
      1,
    );
    expect(found[0]).toMatch(/^earlier conversation with this caller, \d{4}-\d{2}-\d{2}: Caller: /);
    expect(given(r).join('').length).toBeLessThanOrEqual(REMEMBERED_MAX_CHARS + 4000);
    // After the note of the last call, and never as a rule.
    expect(given(r)[0]).toMatch(/^about this caller/);
    expect(r.model.requests.at(-1)?.input.rules.text).not.toContain('4711');
    await call.hangUp();

    await r.link(r.chatId(), r.phoneId());
    const chat = await r.chat();
    await chat.write('What was the order number of my walnut desk again?');
    expect(passages(r).join()).toContain('4711');

    // Another caller, and the same number without the carrier's word, get nothing.
    for (const other of [{ number: '+12025550148' }, { assurance: 'claimed' as const }]) {
      const stranger = await r.call(other);
      await stranger.say('What was the order number of my walnut desk again?');
      expect(given(r)).toEqual([]);
      await stranger.hangUp();
    }
    expect(r.errors).toEqual([]);
    // About 4 s alone, but each of the 40 calls waits for background indexing, and with scripts/verify's
    // workers on a loaded machine that has run past 60 s (PANT-2712). The limit is for a stuck run, not speed.
  }, 180_000);

  it('brings the last conversation in full on every turn, once, and not when it is too long', async () => {
    const r = await sharedMemoryRig();
    await finished(r, ['I ordered a walnut desk.', 'Please deliver it on Tuesday.']);
    const call = await r.call();
    await call.say('Hello?');
    expect(passages(r)).toHaveLength(1);
    expect(passages(r)[0]).toContain('walnut desk.\nAssistant: ');
    await call.say('Where is my walnut desk?');
    expect(passages(r)).toHaveLength(1);
    await call.hangUp();

    const set = await r.h.run(['settings', 'set', 'studio', 'memory.last_call_max_chars', '0']);
    expect(set).toMatchObject({ code: 0, err: '' });
    const next = await r.call();
    await next.say('Hello?');
    expect(passages(r)).toEqual([]);
    await next.say('Where is my walnut desk?');
    expect(passages(r).join()).toContain('Caller: I ordered a walnut desk.');
    await next.hangUp();
  });

  it('cuts what is found to the number of characters that is set', async () => {
    const r = await sharedMemoryRig();
    const filler = Array.from({ length: 12 }, (_, n) => `Filler ${n}: ${'so it goes on and on '.repeat(8)}`);
    await finished(r, [...filler, 'The walnut desk is for Kim.', ...filler.slice(0, 2)]);
    await r.h.run(['settings', 'set', 'studio', 'memory.recall_max_chars', '500']);
    const call = await r.call();
    await call.say('Who was the walnut desk for?');
    expect(passages(r)).toHaveLength(1);
    expect(passages(r)[0]?.length).toBeLessThanOrEqual(500);
    expect(passages(r)[0]).toContain('for Kim.');
    await call.hangUp();
  });
});

describe('M6.21 a memory that is slow or fails', () => {
  it.each([
    ['late', () => new Promise<never[]>((resolve) => setTimeout(() => resolve([]), 1000).unref())],
    ['failed', () => Promise.reject(new Error('the caller said zirconquartz'))],
  ])('the reply starts without it, and the live view has one event: %s', async (reason, recall) => {
    const r = await sharedMemoryRig(['studio'], (memory) => ({ ...memory, recall }));
    const events = skippedEvents(r);
    const call = await r.call();
    const before = performance.now();
    expect(await call.say('What was my order number?')).toContain('noted');
    expect(performance.now() - before).toBeLessThan(900);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ sessionId: call.sessionId, scopeId: 'studio', data: { reason } });
    expect(JSON.stringify([events, r.errors])).not.toContain('zirconquartz');
    await call.hangUp();
  });
});

describe('M6.23 calls from before this version', () => {
  const start = async (r: CardRig) => {
    const opened = await openCallerCards(r.mechanism, r.home, r.slug);
    await opened.resume();
    await opened.close();
  };
  const found = async (r: CardRig, assurance?: 'claimed') =>
    (await r.memory.recall?.(r.contact(undefined, assurance), 'walnut desk', { limit: 20 })) ?? [];

  it('are searchable once after two starts, and one that was not vouched for never', async () => {
    const r = await cardRig();
    const ids: string[] = [];
    for (let n = 1; n <= 5; n++) {
      ids.push(await r.ended(n, { endedAt: `2026-03-0${n}T10:00:00.000Z`, said: `The walnut desk, part ${n}.` }));
    }
    await r.ended(6, { endedAt: '2026-03-06T10:00:00.000Z', said: 'A secret walnut desk.', assurance: 'claimed' });
    expect(await found(r)).toEqual([]);
    expect(await hasUnindexed(r.store)).toBe(true);

    await start(r);
    const once = await found(r);
    expect(once.map((hit) => hit.conversationId).sort()).toEqual(ids);
    expect(JSON.stringify(once)).not.toContain('secret');
    expect(await hasUnindexed(r.store)).toBe(false);

    await start(r);
    expect(await found(r)).toEqual(once);
    expect(await (r.store.installMemory ?? r.store).all('select * from memory_conversations_fts')).toHaveLength(5);
    expect(await found(r, 'claimed')).toEqual([]);
  });
});
