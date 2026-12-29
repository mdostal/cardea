// UI.47: the runtime that cannot speak for the operator, two operators at once, and a reply in flight.
import type { TurnDecision } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { linesOf, OPERATOR, settled, takeoverRig } from '../support/takeover-rig.js';

describe('takeover edges (UI.47)', () => {
  it('unsupported runtime', async () => {
    const rig = takeoverRig({ operatorSpeech: false });
    const call = await rig.begin();
    await expect(rig.service.say(call.sessionId, 'Hello.', OPERATOR)).rejects.toMatchObject({
      code: 'unsupported_by_runtime',
    });
    await expect(rig.service.take(call.sessionId, OPERATOR)).rejects.toMatchObject({
      code: 'unsupported_by_runtime',
    });
    const list = await rig.api('calls.live.list', { slug: 'studio' });
    expect(list.body.data.sessions[0].controls).toEqual(['forward_now', 'end']);
    // The conversation is the model's as before, and the two other controls work.
    expect(await call.say('Hello.')).toEqual(['How can I help?']);
    expect(rig.audit).toEqual([]);
    await rig.service.end(call.sessionId, OPERATOR);
    expect(rig.voice.terminated).toHaveLength(1);
  });

  it('second take is refused', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    const results = await Promise.allSettled([
      rig.service.take(call.sessionId, { via: 'api', tokenId: 'device-one' }),
      rig.service.take(call.sessionId, { via: 'api', tokenId: 'device-two' }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect((results[1] as PromiseRejectedResult).reason).toMatchObject({ code: 'already_taken' });
    expect(rig.ofType('takeover.state').map((e) => e.data.operatorSessionId)).toEqual(['device-one']);
    await rig.service.release(call.sessionId, OPERATOR);
    await expect(rig.service.release(call.sessionId, OPERATOR)).rejects.toMatchObject({ code: 'not_taken' });
  });

  it('take aborts the reply in flight', async () => {
    let answer: (decision: TurnDecision) => void = () => {};
    const rig = takeoverRig({
      answer: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const call = await rig.begin();
    const replies = call.say('Can you put me through?');
    while (rig.model.requests.length === 0) await settled();
    const taking = rig.service.take(call.sessionId, OPERATOR);
    await settled();
    expect(rig.model.requests[0]?.signal.aborted).toBe(true);
    // The model answers all the same, too late.
    answer({ say: 'Too late.', action: null });
    await taking;
    expect(await replies).toEqual([]);
    expect(JSON.stringify(rig.events)).not.toContain('Too late.');

    // The caller's unanswered line is kept, once; the dropped reply is not.
    await rig.service.release(call.sessionId, OPERATOR);
    const next = call.say('Hello?');
    while (rig.model.requests.length === 1) await settled();
    answer({ say: 'Yes, I am here.', action: null });
    // They were asked for their name last and gave none, so it is asked again (PANT-4142).
    expect(await next).toEqual(['Yes, I am here. May I have your name?']);
    expect(linesOf(rig.model.requests[1]?.history ?? [])).toEqual(['party: Can you put me through?']);
  });

  it('a call of another receptionist, an ended one and an unknown one are all not live', async () => {
    const rig = takeoverRig();
    const call = await rig.begin();
    const elsewhere = await rig.api('calls.live.release', { slug: 'atelier', session_id: call.sessionId });
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.body.error.message).toMatch(/^not_live: /);
    await call.hangUp();
    for (const id of [call.sessionId, 'call-99']) {
      await expect(rig.service.say(id, 'Hello?', OPERATOR)).rejects.toMatchObject({ code: 'not_live' });
      await expect(rig.service.end(id, OPERATOR)).rejects.toMatchObject({ code: 'not_live' });
    }
  });
});
