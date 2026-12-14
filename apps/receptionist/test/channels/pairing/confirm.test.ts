// C4.53: a person can be talked into keying a code somebody else asked for. The right code only asks a
// fixed question; without a keyed 1 in time there is no link, and the code is spent either way.
import { describe, expect, it } from 'vitest';
import { PAIRING_CALL_LINES } from '../../../src/channels/pairing-filter.js';
import { MODEL_LINE, pairingRig } from './rig.js';

type Call = Awaited<ReturnType<Awaited<ReturnType<typeof pairingRig>>['call']>>;

describe('C4.53 the keyed confirmation', () => {
  it('no link without the keyed confirmation', async () => {
    const r = await pairingRig();
    const chat = await r.chat();
    expect(PAIRING_CALL_LINES.question).toContain('press 1 to link');
    expect(PAIRING_CALL_LINES.question).toContain('chat account');
    expect(PAIRING_CALL_LINES.question).toContain('this phone');

    const without: Record<string, (call: Call) => Promise<unknown>> = {
      'hangs up': async (call) => call.hangUp(),
      'says yes': async (call) => expect(await call.say('Yes.')).toBe(PAIRING_CALL_LINES.notLinked),
      'keys 2': async (call) => expect(await call.key('2')).toBe(PAIRING_CALL_LINES.notLinked),
      'waits 21 seconds': async (call) => {
        r.time.elapse(21_000);
        expect(await call.key('1')).toBe(PAIRING_CALL_LINES.notLinked);
      },
    };
    for (const [what, act] of Object.entries(without)) {
      const code = await r.codeFor(chat, `T0EXAMPLE:U0${what.replace(/\W/g, '').toUpperCase()}`);
      const call = await r.call();
      expect(await call.key(`*${code}`), what).toBe(PAIRING_CALL_LINES.question);
      r.time.elapse(4_000);
      await act(call);
      expect(await r.links(), what).toEqual([]);
      const again = await r.call();
      expect(await again.key(`*${code}`), what).toBe(PAIRING_CALL_LINES.wrong);
      expect(await again.key('1'), what).toMatch(MODEL_LINE);
      expect(await r.links(), what).toEqual([]);
    }
    expect(r.notices).toEqual([]);
    expect((await r.audit()).map((row) => row.reason)).not.toContain('linked');
  });

  it('a 1 keyed before the question can have been heard asks it once more, and only once', async () => {
    const r = await pairingRig();
    const chat = await r.chat();
    const call = await r.call();
    expect(await call.key(`*${await r.codeFor(chat)}1`)).toBe(PAIRING_CALL_LINES.question);
    expect(await r.links()).toEqual([]);
    expect(await call.key('1')).toBe(PAIRING_CALL_LINES.notLinked);
    expect(await r.links()).toEqual([]);
  });

  it('what is said long after the question is ordinary conversation', async () => {
    const r = await pairingRig();
    const chat = await r.chat();
    const call = await r.call();
    expect(await call.key(`*${await r.codeFor(chat)}`)).toBe(PAIRING_CALL_LINES.question);
    r.time.elapse(21_000);
    expect(await call.say('Are you still there?')).toMatch(MODEL_LINE);
    expect(await call.key('1')).toMatch(MODEL_LINE);
    expect(await r.links()).toEqual([]);
  });
});
