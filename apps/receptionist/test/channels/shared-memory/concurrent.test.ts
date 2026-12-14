import { describe, expect, it } from 'vitest';
import { callMemoryKey, LAST_CALL_KEY, type RememberedCall } from '../../../src/calls/memory-writer.js';
import { sharedMemoryRig } from './rig.js';

describe('concurrent voice and text sessions for one contact (C4.78)', () => {
  it('two channels at once lose nothing', async () => {
    const r = await sharedMemoryRig();
    const targetId = r.phoneId();
    await r.link(r.chatId(), targetId);
    const chat = await r.chat();

    // Start a live call and a text session for the same contact at the same time.
    const call = await r.call();
    await call.say('Live call note alpha.');
    await chat.write('Concurrent text note beta.');

    // Both sessions are active; finish the call first, then advance clock and finish the text session.
    r.time.elapse(1_000);
    await call.hangUp();

    r.time.elapse(1_000);
    await chat.idle();

    const memory = await r.memory();
    const contact = { contactId: targetId, assurance: 'carrier_attested' as const };

    // Both call notes exist under their own call/<id> keys.
    const callNote = (await memory.get(callMemoryKey(call.sessionId), { contact })) as RememberedCall | undefined;
    expect(callNote).toBeDefined();
    expect(callNote?.summary).toContain('Live call note alpha');

    // Find the text session's id from the call records or adapter_kv.
    const kvRows = await r.read((db) =>
      db.all<{ key: string }>('select key from adapter_kv where key like ?', [`%${targetId}%call/%`]),
    );
    expect(kvRows.length).toBe(2);

    // last_call is the later finisher's (the text session).
    const lastCall = (await memory.get(LAST_CALL_KEY, { contact })) as RememberedCall | undefined;
    expect(lastCall).toBeDefined();
    expect(lastCall?.summary).toContain('Concurrent text note beta');
    expect(lastCall?.callId).not.toBe(call.sessionId);

    const textNote = (await memory.get(callMemoryKey(lastCall?.callId ?? ''), { contact })) as
      | RememberedCall
      | undefined;
    expect(textNote).toBeDefined();
    expect(textNote?.summary).toContain('Concurrent text note beta');
    expect(r.errors).toEqual([]);
  });
});
