import { describe, expect, it } from 'vitest';
import { LAST_CALL_KEY } from '../../../src/calls/memory-writer.js';
import { memoryTexts, sharedMemoryRig } from './rig.js';

describe('assurance is never raised by a link (C4.75)', () => {
  it('a link does not raise what a session may read or write', async () => {
    const r = await sharedMemoryRig();
    const phoneId = r.phoneId();
    await r.link(r.chatId(), phoneId);

    // Seed private memory via an attested phone call.
    const attestedCall = await r.call({ assurance: 'carrier_attested' });
    await attestedCall.say('Attested private note from the phone call.');
    await attestedCall.hangUp();

    const memory = await r.memory();
    const before = await memory.get(LAST_CALL_KEY, {
      contact: { contactId: phoneId, assurance: 'carrier_attested' },
    });
    expect(before).toBeDefined();

    // 1. Unlinked claimed session of the same contact (phone call with assurance: 'claimed').
    const reqBeforeUnlinked = r.model.requests.length;
    const claimedCall = await r.call({ assurance: 'claimed' });
    await claimedCall.say('Claimed phone call trying to read or write.');
    await claimedCall.hangUp();
    const unlinkedMemory = memoryTexts(r.model.requests[reqBeforeUnlinked]!);

    // 2. Linked claimed session on the scripted text adapter.
    const claimedChat = await r.chat({ adapter: { assurance: 'claimed' } });
    const reqBeforeLinked = r.model.requests.length;
    await claimedChat.write('Claimed linked text trying to read or write.');
    await claimedChat.idle();
    const linkedMemory = memoryTexts(r.model.requests[reqBeforeLinked]!);

    // Identical context (neither sees private memory) and no private write happened.
    expect(linkedMemory).toEqual(unlinkedMemory);
    expect(linkedMemory).toEqual([]);

    const after = await memory.get(LAST_CALL_KEY, {
      contact: { contactId: phoneId, assurance: 'carrier_attested' },
    });
    expect(after).toEqual(before);
    expect(r.errors).toEqual([]);
  });
});
