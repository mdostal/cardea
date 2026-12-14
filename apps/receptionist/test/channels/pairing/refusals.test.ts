// C4.55: both sides have to be attested by their channel, and a code works once within ten minutes.
// Every refusal is a fixed line, and no model is asked for the turn.
import { describe, expect, it } from 'vitest';
import { PAIRING_CALL_LINES } from '../../../src/channels/pairing-filter.js';
import { PAIRING_TEXT_LINES } from '../../../src/channels/text/lines.js';
import { pairingRig } from './rig.js';

describe('C4.55 weak proofs', () => {
  it('weak or stale proofs are refused', async () => {
    const r = await pairingRig();
    const chat = await r.chat();

    // A caller id the carrier does not confirm. The code is not looked at, so it still works after.
    const code = await r.codeFor(chat);
    const claimed = await r.call(undefined, 'claimed');
    expect(await claimed.key(`*${code}`)).toBe(PAIRING_CALL_LINES.claimed);

    // Used: the right phone keys it, says no, and tries again.
    const call = await r.call();
    expect(await call.key(`*${code}`)).toBe(PAIRING_CALL_LINES.question);
    expect(await call.key('2')).toBe(PAIRING_CALL_LINES.notLinked);
    expect(await call.key(`*${code}`)).toBe(PAIRING_CALL_LINES.wrong);

    // Expired, by one millisecond.
    const late = await r.codeFor(chat);
    r.time.elapse(10 * 60_000);
    expect(await (await r.call()).key(`*${late}`)).toBe(PAIRING_CALL_LINES.wrong);

    // An account its platform does not confirm.
    const weak = await r.chat({ assurance: 'claimed', selfPairing: true });
    const codes = (await r.codes()).length;
    expect(await weak.write('link', 'T0EXAMPLE:U0OTHER')).toEqual([PAIRING_TEXT_LINES.claimed]);
    expect(await r.codes()).toHaveLength(codes);

    expect(r.model.requests).toEqual([]);
    expect(await r.links()).toEqual([]);
    expect(r.notices).toEqual([]);
  });

  it('the setting turned off at the question makes no link', async () => {
    const r = await pairingRig();
    const chat = await r.chat();
    const call = await r.call();
    expect(await call.key(`*${await r.codeFor(chat)}`)).toBe(PAIRING_CALL_LINES.question);
    await r.set('identity.self_pairing', 'false');
    r.time.elapse(5_000);
    expect(await call.key('1')).toBe(PAIRING_CALL_LINES.failed);
    expect(await r.links()).toEqual([]);
  });
});
