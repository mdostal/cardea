// C4.57: the person whose account was linked by a code can undo it with one word, whatever the setting
// says now. A link the operator made is the operator's to undo.
import { describe, expect, it } from 'vitest';
import { PAIRING_CALL_LINES } from '../../../src/channels/pairing-filter.js';
import { PAIRING_TEXT_LINES } from '../../../src/channels/text/lines.js';
import { CHAT } from '../harness.js';
import { ACCOUNT, MODEL_LINE, PHONE, pairingRig } from './rig.js';

describe('C4.57 unlink', () => {
  it('the person can undo a pairing', async () => {
    const r = await pairingRig();
    const chat = await r.chat();

    for (const off of [false, true]) {
      expect(await r.pair(chat)).toBe(PAIRING_CALL_LINES.linked);
      expect(await chat.write('Hello.')).toEqual([expect.stringMatching(MODEL_LINE)]);
      expect(r.begun.at(-1)).toEqual({ on: 'chat', contactId: r.phoneId(), assurance: 'carrier_attested' });
      await chat.idle();
      if (off) await r.set('identity.self_pairing', 'false');

      const [requests, notices] = [r.model.requests.length, r.notices.length];
      expect(await chat.write('unlink')).toEqual([PAIRING_TEXT_LINES.unlinked]);
      expect(r.model.requests).toHaveLength(requests);
      expect(await r.links()).toEqual([]);
      expect(r.notices).toHaveLength(notices + 1);
      expect(r.notices.at(-1)).toContain(r.chatId());

      expect(await chat.write('Hello again.')).toEqual([expect.stringMatching(MODEL_LINE)]);
      expect(r.begun.at(-1)).toEqual({ on: 'chat', contactId: r.chatId(), assurance: 'carrier_attested' });
      await chat.idle();
    }

    // The operator's link: the word is ordinary text and the link stays.
    const linked = await r.h.run(
      ['contacts', 'identities', 'link', 'studio', '--phone', PHONE, '--channel', CHAT, '--external-id', ACCOUNT],
      r.h.person,
    );
    expect(linked.err).toBe('');
    const before = await r.links();
    expect(before).toMatchObject([{ linkedBy: 'operator' }]);
    expect(await chat.write('unlink')).toEqual([expect.stringMatching(MODEL_LINE)]);
    expect(await r.links()).toEqual(before);
    // With nothing linked, it is ordinary text too.
    expect(await chat.write('unlink', 'T0EXAMPLE:U0OTHER')).toEqual([expect.stringMatching(MODEL_LINE)]);
  });
});
