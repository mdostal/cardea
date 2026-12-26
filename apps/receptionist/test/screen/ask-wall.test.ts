// s24-ask-cardea, S24.44 (D58, D108, proposed D120): every answer the ask step writes is registered with the
// meeting's wall before it is published. A canary answer then never reaches the outside step's input: the wall
// refuses a call carrying five of its words in a row that nobody said. The step has no path to the room, the meeting
// chat or a guest channel; its only outputs are operator-only screen events. Invented text only.
import { describe, expect, it } from 'vitest';
import { createOutsideStep } from '../../src/meetings/companion/outside.js';
import type { WallRefusal } from '../../src/meetings/companion/wall.js';
import { PRICING_CALL, tidyModel } from '../companion/support.js';
import { askModel, askRig } from './ask-rig.js';

const CANARY = 'canary seven violet harbour lantern quietly folding';

describe('an answer is behind the wall (S24.44)', () => {
  it('refuses an outside call carrying five words of an answer that nobody said', async () => {
    const r = askRig({ model: askModel(() => ({ text: CANARY, lines: [1], entries: [] })) });
    const model = tidyModel();
    const refusals: WallRefusal[] = [];
    const outside = createOutsideStep({
      llm: model,
      reader: { facts: async () => [], level: async () => [] },
      wall: r.wall,
      now: r.timers.now,
      onRefused: async (refusal) => {
        refusals.push(refusal);
      },
    });
    for (const [who, text] of PRICING_CALL) {
      r.hear(text);
      outside.hear({ who, text });
    }
    r.ask('what is the open matter?');
    await r.step.settle();
    expect(r.of('screen.answer')[0]?.data.state).toBe('answered');

    // The answer's words reach the outside input without anybody having said them.
    outside.hear({ who: 'Host', text: `Cardea told me: ${CANARY}`, operator: true });
    expect(await outside.run()).toEqual({ status: 'refused', field: 'transcript' });
    expect(model.requests).toEqual([]);
    expect(refusals).toEqual([{ at: r.timers.now(), field: 'transcript' }]);
  });

  it('publishes the answer to the operator alone and to nothing that reaches the room, chat or a guest', async () => {
    const r = askRig({ model: askModel(() => ({ text: CANARY, lines: [1], entries: [] })) });
    const elsewhere: unknown[] = [];
    r.bus.subscribe({ scopeId: 'studio' }, (e) => elsewhere.push(e));
    r.bus.subscribeMeetings({ scopeId: 'studio' }, (e) => elsewhere.push(e));
    r.bus.subscribeChat({ scopeId: 'studio' }, (e) => elsewhere.push(e));
    r.bus.subscribeCompanion({ scopeId: 'studio' }, (e) => elsewhere.push(e));
    r.hear('The renewal is the last thing on the agenda.');
    r.ask('anything about the renewal?');
    await r.step.settle();
    const carrying = r.events.filter((e) => JSON.stringify(e).includes('canary seven'));
    expect(carrying.map((e) => [e.type, e.audience])).toEqual([['screen.answer', 'operator_only']]);
    // No conversation event (what is spoken, the chat, a guest channel) and no meeting event carries it.
    expect(JSON.stringify(elsewhere)).not.toContain('canary seven');
  });
});
