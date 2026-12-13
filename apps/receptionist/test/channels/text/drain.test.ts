// C4.12 (c4-channel-message-contract): no text session outlives the service. On drain every open
// session is finished and recorded, listening stops, and disposing twice is harmless.
import { afterEach, describe, expect, it } from 'vitest';
import { type TextRig, textRig } from './rig.js';

let rig: TextRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

describe('C4.12 drain', () => {
  it('open sessions are finished on drain', async () => {
    rig = await textRig();
    await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Hello, a first question.' });
    await rig.post({ thread: 'D-bravo', from: 'U-bravo', text: 'Hello, a second question.' });
    expect(rig.ofType('session.started')).toHaveLength(2);
    expect(rig.ofType('session.ended')).toHaveLength(0);
    expect(rig.platform.listening()).toBe(true);

    // The service drains: the run's signal aborts.
    rig.running.abort();
    await rig.run;
    await rig.settle();

    const ended = rig.ofType('session.ended');
    expect(ended).toHaveLength(2);
    for (const e of ended) expect(e.data).toMatchObject({ outcome: 'ended', why: 'caller_hung_up' });
    const calls = await rig.calls();
    expect(calls).toHaveLength(2);
    expect(rig.platform.listening()).toBe(false);

    // Disposing twice does not throw, and a message after the drain begins nothing.
    await expect(rig.channel.dispose()).resolves.toBeUndefined();
    await expect(rig.channel.dispose()).resolves.toBeUndefined();
    await rig.platform.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Are you still there?' });
    await rig.settle();
    expect(rig.ofType('session.started')).toHaveLength(2);
    expect(rig.model.requests).toHaveLength(2);
  });
});
