// C4.54: an account that is not a person's (an agent, a bot) is never offered pairing: its adapter does
// not declare `selfPairing`, and then both words are ordinary text whatever the setting says.
import { describe, expect, it } from 'vitest';
import { linkContact } from '../../../src/knowledge/contact-links.js';
import { MODEL_LINE, pairingRig } from './rig.js';

describe('C4.54 accounts that are not a person', () => {
  it('peers are never offered pairing', async () => {
    const r = await pairingRig();
    const peer = await r.chat({ assurance: 'carrier_attested', selfPairing: false });
    // One that a pairing linked before its platform stopped declaring it.
    await r.change((tx) =>
      linkContact(tx, {
        aliasId: r.chatId(),
        contactId: r.phoneId(),
        aliasKind: 'scripted',
        linkedBy: 'pairing',
        at: '2026-01-01T00:00:00.000Z',
      }),
    );
    const before = await r.links();

    expect(await peer.write('link')).toEqual([expect.stringMatching(MODEL_LINE)]);
    expect(await peer.write('unlink')).toEqual([expect.stringMatching(MODEL_LINE)]);
    expect(await peer.write('link', 'T0EXAMPLE:U0AGENT')).toEqual([expect.stringMatching(MODEL_LINE)]);

    expect(r.model.requests).toHaveLength(3);
    expect(await r.codes()).toEqual([]);
    expect(await r.links()).toEqual(before);
    expect(await r.audit()).toEqual([]);
    expect(r.notices).toEqual([]);
  });
});
