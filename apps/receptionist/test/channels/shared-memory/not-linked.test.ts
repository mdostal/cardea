import { describe, expect, it } from 'vitest';
import { memoryTexts, sharedMemoryRig } from './rig.js';

describe('unlinked identities share nothing (C4.73)', () => {
  it('no link, nothing shared', async () => {
    const r = await sharedMemoryRig();
    const chat = await r.chat();

    // Call leaves a note on the phone contact.
    const firstCall = await r.call();
    await firstCall.say('Secret phone topic alpha.');
    await firstCall.hangUp();

    // Unlinked text session sees nothing from the call.
    const reqBeforeText = r.model.requests.length;
    await chat.write('Secret chat topic beta.');
    const textReq = r.model.requests[reqBeforeText];
    expect(textReq).toBeDefined();
    expect(memoryTexts(textReq!)).toEqual([]);
    await chat.idle();

    // Subsequent call sees its own prior note, never the text session's note.
    const reqBeforeSecondCall = r.model.requests.length;
    const secondCall = await r.call();
    await secondCall.say('Checking in again.');
    await secondCall.hangUp();

    const callReq = r.model.requests[reqBeforeSecondCall];
    expect(callReq).toBeDefined();
    const callMemory = memoryTexts(callReq!).join('\n');
    expect(callMemory).toContain('Secret phone topic alpha');
    expect(callMemory).not.toContain('Secret chat topic beta');
    expect(r.errors).toEqual([]);
  });
});
