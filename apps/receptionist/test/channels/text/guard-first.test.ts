// C4.5 (c4-channel-message-contract): a reply reaches the adapter only after the output guard passed it.
import { afterEach, describe, expect, it } from 'vitest';
import { type TextRig, textRig } from './rig.js';

let rig: TextRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const SECRET = 'sk-fixture-0000-SECRET-VALUE';

describe('C4.5 guard first', () => {
  it('nothing is delivered before the guard', async () => {
    let n = 0;
    rig = await textRig({
      secrets: [SECRET],
      answer: () =>
        ++n === 1
          ? { say: `Sure, the key is ${SECRET}.`, action: null }
          : { say: 'Thank you, I have noted that.', action: null },
    });
    await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: 'What is your key?' });
    const first = rig.timeline.slice();
    await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: 'I would like a call back.' });

    // The blocked text never reaches the adapter, in any message.
    const all = rig.platform.delivered.map((d) => d.text).join('\n');
    expect(all).not.toContain(SECRET);
    expect(all).toContain('Thank you, I have noted that.');

    // The guard's replacement went out instead, and the passed reply as it was.
    expect(rig.platform.delivered.map((d) => d.text)).toEqual([
      'I cannot help with that, but I can take a message.',
      'Thank you, I have noted that.',
    ]);
    // Each turn: progress on, the reply as the guard let it out (`reply.spoken`), progress off,
    // and only then the delivery. Nothing is sent while the turn is still running.
    const steps = (timeline: string[]) =>
      timeline.filter((t) => t === 'deliver' || t === 'reply.spoken' || t.startsWith('progress.'));
    expect(steps(first)).toEqual(['progress.on', 'reply.spoken', 'progress.off', 'deliver']);
    expect(steps(rig.timeline)).toEqual([
      ...['progress.on', 'reply.spoken', 'progress.off', 'deliver'],
      ...['progress.on', 'reply.spoken', 'progress.off', 'deliver'],
    ]);
    // What the guard passed is what was delivered; the blocked text is in no event either.
    const spoken = rig.ofType('reply.spoken').map((e) => JSON.stringify(e.untrusted));
    expect(spoken[0]).toContain('I cannot help with that');
    expect(JSON.stringify(rig.events)).not.toContain(SECRET);

    // Progress says on or off, nothing else.
    expect(rig.platform.progress.length).toBeGreaterThanOrEqual(4);
    for (const call of rig.platform.progress) expect(Object.keys(call).sort()).toEqual(['on', 'threadId']);
  });
});
