// UI.43: while the operator holds the conversation the model is not asked anything; what was said is
// kept and the model has it after the release.
import { firstNumberLimits } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { linesOf, OPERATOR, takeoverRig } from '../support/takeover-rig.js';

describe('take and release (UI.43)', () => {
  it('the model is paused, turns are held, release restores history', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    await rig.service.take(call.sessionId, OPERATOR);

    expect(await call.say('Is Robin there?')).toEqual([]);
    await rig.service.say(call.sessionId, 'This is Robin speaking.', OPERATOR);
    expect(await call.say('Great, can we meet on Friday?')).toEqual([]);
    expect(rig.model.requests).toHaveLength(0);
    expect(rig.ofType('turn.heard').map((e) => e.untrusted?.text?.text)).toEqual([
      'Is Robin there?',
      'Great, can we meet on Friday?',
    ]);

    await rig.service.release(call.sessionId, OPERATOR);
    expect(rig.model.requests).toHaveLength(0);
    expect(await call.say('Are you still there?')).toEqual(['How can I help?']);
    expect(rig.model.requests).toHaveLength(1);
    expect(linesOf(rig.model.requests[0]?.history ?? []).slice(0, 3)).toEqual([
      'party: Is Robin there?',
      'assistant: This is Robin speaking.',
      'party: Great, can we meet on Friday?',
    ]);

    expect(rig.ofType('takeover.state').map((e) => e.data)).toEqual([
      { mode: 'operator', action: 'take', operatorSessionId: 'operator' },
      { mode: 'operator', action: 'say', operatorSessionId: 'operator' },
      { mode: 'model', action: 'release', operatorSessionId: 'operator' },
    ]);
  });

  it('the turn limit counts only what the model answers (PANT-3303)', async () => {
    const rig = takeoverRig({ limits: { ...firstNumberLimits, maxTurns: 3 } });
    const call = await rig.begin();
    await rig.service.take(call.sessionId, OPERATOR);
    for (const line of ['One.', 'Two.', 'Three.', 'Four.']) await call.say(line);
    expect(rig.model.requests).toHaveLength(0);
    expect(call.live.signal.aborted).toBe(false);
    await rig.service.say(call.sessionId, 'Back to the receptionist now.', OPERATOR);
    await rig.service.release(call.sessionId, OPERATOR);
    for (const line of ['Five.', 'Six.', 'Seven.', 'Eight.']) await call.say(line);
    expect(call.live.signal.aborted).toBe(true);
  });
});
