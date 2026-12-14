import { describe, expect, it } from 'vitest';
import { memoryTexts, sharedMemoryRig } from './rig.js';

describe('shared memory across voice and text (C4.72)', () => {
  it('a call and a text conversation share memory', async () => {
    const r = await sharedMemoryRig();
    await r.link(r.chatId(), r.phoneId());
    const chat = await r.chat();

    // 1. Call leaves a note; text session then begins and sees the call's last_call note.
    const firstCall = await r.call();
    await firstCall.say('Checking on the Tuesday delivery invoice.');
    await firstCall.hangUp();

    const reqBeforeText = r.model.requests.length;
    await chat.write('Following up from my call about the invoice.');
    const textReq = r.model.requests[reqBeforeText];
    expect(textReq).toBeDefined();
    expect(memoryTexts(textReq!).join('\n')).toContain('Tuesday delivery invoice');

    // End the text session so it writes its own last_call note.
    await chat.idle();

    // 2. Reverse order: a subsequent call sees the text session's note.
    const reqBeforeSecondCall = r.model.requests.length;
    const secondCall = await r.call();
    await secondCall.say('Any update on that?');
    await secondCall.hangUp();

    const callReq = r.model.requests[reqBeforeSecondCall];
    expect(callReq).toBeDefined();
    expect(memoryTexts(callReq!).join('\n')).toContain('Following up from my call about the invoice');
    expect(r.errors).toEqual([]);
  });
});
