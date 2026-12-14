// C4.56: how often anybody may ask for a code or guess one. The counts are in the receptionist's own
// file, so neither a new call nor a restart gives new guesses.
import { describe, expect, it } from 'vitest';
import { PAIRING_CALL_LINES } from '../../../src/channels/pairing-filter.js';
import { PAIRING_TEXT_LINES } from '../../../src/channels/text/lines.js';
import { otherThan, pairingRig } from './rig.js';

describe('C4.56 limits', () => {
  it('guessing is bounded', async () => {
    const r = await pairingRig();
    const chat = await r.chat();

    // Ten codes in a day for one account; the eleventh is refused, another account still gets one.
    for (let i = 0; i < 10; i++) await r.codeFor(chat);
    expect(await chat.write('link')).toEqual([PAIRING_TEXT_LINES.tooMany]);
    const code = await r.codeFor(chat, 'T0EXAMPLE:U0SECOND');

    // Five wrong codes for one phone, over two calls; the sixth try is refused, also with the right code.
    const guesses = async (number: string, count: number) => {
      for (let i = 0; i < count; i++) {
        const call = await r.call(number);
        expect(await call.key(`*${otherThan(code, i + 1)}`)).toBe(PAIRING_CALL_LINES.wrong);
      }
    };
    await guesses('+12025550101', 5);
    const sixth = await r.call('+12025550101');
    expect(await sixth.key(`*${otherThan(code, 9)}`)).toBe(PAIRING_CALL_LINES.too_many);
    expect(await sixth.key(`*${code}`)).toBe(PAIRING_CALL_LINES.too_many);

    // Twenty wrong codes in an hour over four phones; then pairing is paused for everybody.
    await guesses('+12025550102', 5);
    await guesses('+12025550103', 5);
    await guesses('+12025550104', 5);
    const next = await r.call('+12025550105');
    expect(await next.key(`*${otherThan(code, 1)}`)).toBe(PAIRING_CALL_LINES.paused);
    expect(await next.key(`*${code}`)).toBe(PAIRING_CALL_LINES.paused);
    expect(await chat.write('link', 'T0EXAMPLE:U0THIRD')).toEqual([PAIRING_TEXT_LINES.paused]);
    expect(await r.links()).toEqual([]);
    expect((await r.audit()).filter((row) => row.reason === 'pairing_paused')).toHaveLength(1);

    // An hour later it works again, for a phone that has guesses left.
    r.time.elapse(60 * 60_000);
    const fresh = await r.codeFor(chat, 'T0EXAMPLE:U0SECOND');
    expect(await (await r.call('+12025550105')).key(`*${fresh}`)).toBe(PAIRING_CALL_LINES.question);
    expect(await (await r.call('+12025550101')).key(`*${fresh}`)).toBe(PAIRING_CALL_LINES.too_many);
    expect(r.model.requests).toEqual([]);
  });
});
