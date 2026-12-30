// C4.3 (c4-channel-message-contract): a quiet session ends on its own; a later message begins another.
import { afterEach, describe, expect, it } from 'vitest';
import { runTextChannel, TextLimitError } from '../../../src/channels/text/index.js';
import { scriptedTextChannel } from '../../../src/channels/text/scripted.js';
import { openGate } from '../../support/permits.js';
import { type TextRig, textRig } from './rig.js';

let rig: TextRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const MINUTE = 60_000;

describe('C4.3 idle sessions', () => {
  it('idle end and new session', async () => {
    rig = await textRig();
    await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Hello, I have a question.' });
    expect(rig.ofType('session.started')).toHaveLength(1);

    // Just short of the idle time: still open. Then the 30 minutes since the last message pass.
    rig.time.elapse(29 * MINUTE);
    await rig.settle();
    expect(rig.ofType('session.ended')).toHaveLength(0);
    rig.time.elapse(MINUTE);
    await rig.settle();
    rig.time.elapse(60 * MINUTE);
    await rig.settle();

    // Ended once, recorded as the other party leaving.
    const ended = rig.ofType('session.ended');
    expect(ended).toHaveLength(1);
    expect(ended[0]?.data).toMatchObject({ outcome: 'ended', why: 'caller_hung_up' });
    const calls = await rig.calls();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.outcome).toEqual({ kind: 'ended', why: 'caller_hung_up' });

    // A later message begins a new session.
    await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: 'One more thing.' });
    const begun = rig.ofType('session.started');
    expect(begun).toHaveLength(2);
    expect(begun[1]?.sessionId).not.toBe(ended[0]?.sessionId);

    // The idle time has an upper bound: 241 minutes is refused.
    const { parts } = scriptedTextChannel();
    const build = (idleMinutes: number) =>
      runTextChannel(parts, {
        salt: 's',
        audience: () => 'guests',
        gate: openGate,
        clock: { now: () => 0 },
        limits: { idleMinutes },
      });
    expect(() => build(241)).toThrow(TextLimitError);
    expect(() => build(241)).toThrow(/idle/i);
    expect(() => build(240)).not.toThrow();
  });
});
