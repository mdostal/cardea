// M6-02 through the real composition: the phone path writes a call, its caller's card is updated
// behind it, and a chat of the same person, linked, starts with that card.
import { describe, expect, it, vi } from 'vitest';
import { CARD_KEY, readCard } from '../../../src/calls/card.js';
import { memoryTexts, sharedMemoryRig } from './rig.js';

describe('a card made by the phone path', () => {
  it('is what the next conversation starts with, on every channel', async () => {
    const r = await sharedMemoryRig();
    await r.link(r.chatId(), r.phoneId());
    const chat = await r.chat();
    r.cards.next = [
      { op: 'add', line: 0, kind: 'project', name: 'desk', value: 'a walnut desk', by: 'the caller', on: '' },
    ];
    const call = await r.call();
    await call.say('I ordered a desk.');
    await call.hangUp();
    const memory = await r.memory();
    const contact = { contactId: r.phoneId(), assurance: 'carrier_attested' } as const;
    await vi.waitFor(async () => {
      expect(readCard(await memory.get(CARD_KEY, { contact }))?.lines).toHaveLength(1);
    });

    const before = r.model.requests.length;
    await chat.write('Hello, me again.');
    const remembered = memoryTexts(r.model.requests[before]);
    expect(remembered).toHaveLength(2); // The card, then the call itself, which is short.
    expect(remembered[0]).toContain('project, desk: a walnut desk (the caller, ');
    expect(remembered[1]).toContain('Caller: I ordered a desk.');
    expect(r.errors).toEqual([]);
  });
});
