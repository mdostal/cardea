// C4.4 (c4-channel-message-contract): a text channel takes messages; it never puts anyone through.
import { afterEach, describe, expect, it } from 'vitest';
import { type TextRig, textRig } from './rig.js';

let rig: TextRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

describe('C4.4 message only', () => {
  it('a text channel never forwards', async () => {
    rig = await textRig({
      // The receptionist has a forward target, and the model asks for it every turn.
      answer: () => ({ say: 'Let me put you through.', action: { type: 'forward', targetId: 'studio-desk' } }),
    });
    expect(rig.model.requests).toHaveLength(0);
    await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Please put me through to the studio desk.' });
    await rig.post({ thread: 'D-alpha', from: 'U-alpha', text: 'Put me through now.' });
    await rig.close();
    await rig.settle();

    expect(rig.model.requests.length).toBeGreaterThan(0);
    // The session was built without the target, and nothing tried to reach it.
    expect(rig.ofType('session.started')[0]?.data.mode).toBe('message_only');
    expect(JSON.stringify(rig.model.requests.map((r) => r.input))).not.toContain('studio-desk');
    expect(rig.ofType('forward.attempted')).toEqual([]);
    expect(rig.ofType('forward.result')).toEqual([]);
    expect(rig.ofType('action.decided').filter((e) => e.data.action === 'forward')).toEqual([]);

    // The forward the model asked for became a message, in each session the two messages took.
    const decided = rig.ofType('action.decided');
    expect(decided.length).toBeGreaterThan(0);
    for (const e of decided) expect(e.data.action).toBe('take_message');
    const ended = rig.ofType('session.ended');
    expect(ended.length).toBeGreaterThan(0);
    for (const e of ended) expect(['message_taken', 'ended']).toContain(e.data.outcome);
    const calls = await rig.calls();
    expect(calls).toHaveLength(ended.length);
    for (const call of calls) expect(['message_taken', 'ended']).toContain((call.outcome as { kind: string }).kind);
    rig = undefined;
  });
});
