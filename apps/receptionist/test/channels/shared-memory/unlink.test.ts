import { describe, expect, it } from 'vitest';
import { LAST_CALL_KEY } from '../../../src/calls/memory-writer.js';
import { memoryTexts, sharedMemoryRig } from './rig.js';

describe('unlinking stops sharing immediately (C4.77)', () => {
  it('after unlink, nothing is shared', async () => {
    const r = await sharedMemoryRig();
    const aliasId = r.chatId();
    const targetId = r.phoneId();
    await r.link(aliasId, targetId);
    const chat = await r.chat();

    // Call leaves a note on the target contact.
    const call = await r.call();
    await call.say('Target note before unlink.');
    await call.hangUp();

    // First text session sees the target's note and begins under targetId.
    const reqFirst = r.model.requests.length;
    await chat.write('First text while linked.');
    expect(memoryTexts(r.model.requests[reqFirst]!).join('\n')).toContain('Target note before unlink');
    expect(r.begun.at(-1)?.contactId).toBe(targetId);
    await chat.idle();

    // Remove the link between the two text sessions.
    await r.unlink(aliasId);

    // Second text session begins under the alias's own id and sees none of the former target's notes.
    const reqSecond = r.model.requests.length;
    await chat.write('Second text after unlink.');
    expect(r.begun.at(-1)?.contactId).toBe(aliasId);
    expect(memoryTexts(r.model.requests[reqSecond]!)).toEqual([]);
    await chat.idle();

    // All of the former target's notes are still present for the target.
    const memory = await r.memory();
    const targetLast = await memory.get(LAST_CALL_KEY, {
      contact: { contactId: targetId, assurance: 'carrier_attested' },
    });
    expect(targetLast).toBeDefined();
    expect(JSON.stringify(targetLast)).toContain('First text while linked');
    expect(r.errors).toEqual([]);
  });
});
