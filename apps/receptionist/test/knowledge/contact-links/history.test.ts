// C4.49: a link changes whose memory is read from now on. What was written under the account before is
// neither moved nor read through the link, and the command says so before it runs.
import { describe, expect, it } from 'vitest';
import { LAST_CALL_KEY } from '../../../src/calls/memory-writer.js';
import { CHAT } from '../../channels/harness.js';
import { ACCOUNT, PHONE, pairingRig } from '../../channels/pairing/rig.js';

describe('C4.49 history', () => {
  it('earlier history is not moved', async () => {
    const r = await pairingRig();
    const note = (contactId: string, summary: string) =>
      r
        .memory()
        .put(
          LAST_CALL_KEY,
          { callId: 'earlier', endedAt: '2026-01-01T00:00:00.000Z', outcome: 'message_taken', summary },
          { contact: { contactId, assurance: 'carrier_attested' }, visibility: 'private', provenance: 'summary' },
        );
    await note(r.chatId(), 'Asked about the blue folder.');
    await note(r.phoneId(), 'Asked about the green folder.');
    const chat = await r.chat();
    const given = () => JSON.stringify(r.model.requests.at(-1)?.input.context ?? []);

    await chat.write('Hello.');
    expect(given()).toContain('blue folder');
    expect(given()).not.toContain('green folder');

    let described = '';
    const linked = await r.h.run(
      ['contacts', 'identities', 'link', 'studio', '--phone', PHONE, '--channel', CHAT, '--external-id', ACCOUNT],
      {
        ...r.h.person,
        confirm: async (question: string) => {
          described = question;
          // Asked before anything is written.
          expect(await r.links()).toEqual([]);
          return true;
        },
      },
    );
    expect(linked.err).toBe('');
    expect(described).toContain('not moved and not read through the link');
    expect(linked.out).toContain('not moved and not read through the link');

    // The session that is open stays as it began; the next one reads the phone contact's notes only.
    r.time.elapse(31 * 60_000);
    await r.memory().get(LAST_CALL_KEY);
    await note(r.phoneId(), 'Asked about the green folder.');
    await chat.write('Hello, me again.');
    expect(r.begun.map((s) => s.contactId)).toEqual([r.chatId(), r.phoneId()]);
    expect(given()).toContain('green folder');
    expect(given()).not.toContain('blue folder');

    // It is still the account's own, under its own id.
    const own = await r.memory().get('call/earlier', {
      contact: { contactId: r.phoneId(), assurance: 'carrier_attested' },
    });
    expect(own).toBeUndefined();
  });
});
