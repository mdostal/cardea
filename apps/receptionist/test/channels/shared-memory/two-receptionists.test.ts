import { describe, expect, it } from 'vitest';
import { openSystemStore } from '../../../src/store/system-store.js';
import { memoryTexts, sharedMemoryRig } from './rig.js';

describe('receptionist isolation for links and memory (C4.76)', () => {
  it('links stay inside one receptionist', async () => {
    const r = await sharedMemoryRig(['studio', 'annex']);
    // Under D58, callers.shared_memory defaults to on; turn it off to verify per-receptionist isolation.
    const sys = await openSystemStore(r.home);
    try {
      await sys.setInstallSetting('callers.shared_memory', 'false', { surface: 'cli' });
    } finally {
      await sys.close();
    }

    // Link the person in receptionist A ('studio') only.
    await r.link(r.chatId(undefined, 'studio'), r.phoneId(undefined, 'studio'), 'studio');

    const chatA = await r.chat({ name: 'studio' });
    const chatB = await r.chat({ name: 'annex' });

    // Call in A writes a note; linked chat in A sees it.
    const callA = await r.call({ name: 'studio' });
    await callA.say('Private note written in receptionist A.');
    await callA.hangUp();

    const reqA = r.model.requests.length;
    await chatA.write('Checking in on receptionist A.');
    expect(memoryTexts(r.model.requests[reqA]).join('\n')).toContain('Private note written in receptionist A');
    await chatA.idle();

    // Same person in receptionist B (both phone and text) sees nothing written in A.
    const reqBPhone = r.model.requests.length;
    const callB = await r.call({ name: 'annex' });
    await callB.say('Calling receptionist B.');
    await callB.hangUp();
    expect(memoryTexts(r.model.requests[reqBPhone])).toEqual([]);

    const reqBChat = r.model.requests.length;
    await chatB.write('Writing to receptionist B.');
    await chatB.idle();
    expect(memoryTexts(r.model.requests[reqBChat])).toEqual([]);

    expect(r.errors).toEqual([]);
  });
});
