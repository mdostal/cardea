// s24-points, S24.36 (D58, D108, proposed D120): every point the screen publishes is registered with the meeting's
// wall first. When the outside step's input then carries five of its words in a row that nobody said, the wall
// refuses the call before the model sees it. The outside step is the s18 one, on the screen room's wall. Invented
// text only.
import { describe, expect, it } from 'vitest';
import { createOutsideStep } from '../../src/meetings/companion/outside.js';
import type { WallRefusal } from '../../src/meetings/companion/wall.js';
import { PRICING_CALL, tidyModel } from '../companion/support.js';
import { answer, pointsModel, pointsRig } from './points-rig.js';

const POINT = 'Ben sounded unsure about the renewal and may push back';

function outside(wall: ReturnType<typeof pointsRig>['wall'], now: () => number) {
  const model = tidyModel();
  const refusals: WallRefusal[] = [];
  const step = createOutsideStep({
    llm: model,
    reader: { facts: async () => [], level: async () => [] },
    wall,
    now,
    onRefused: async (refusal) => {
      refusals.push(refusal);
    },
  });
  return { model, refusals, step };
}

describe('a published point is behind the wall (S24.36)', () => {
  it('refuses an outside call whose input carries five words of a point in a row that nobody said', async () => {
    const r = pointsRig({ model: pointsModel(() => answer({ points: [{ text: POINT, lines: [6] }] })) });
    const o = outside(r.wall, r.timers.now);
    const said = (text: string) => {
      r.hear(text);
      o.step.hear({ who: 'Ben', text });
    };
    // A call with a matter left open, so the outside step has something to write.
    for (const [, text] of PRICING_CALL) said(text);
    said('The renewal is the last thing on the agenda.');
    r.timers.advance(1_500);
    await r.step.settle();
    expect(r.of('screen.point')).toHaveLength(1);

    // The point's words reach the outside input without the hearing path ever having heard them.
    o.step.hear({ who: 'Host', text: `Note for you: ${POINT}`, operator: true });
    const run = await o.step.run();
    expect(run).toEqual({ status: 'refused', field: 'transcript' });
    expect(o.model.requests).toEqual([]);
    expect(o.refusals).toEqual([{ at: r.timers.now(), field: 'transcript' }]);
  });

  it('does not refuse words of a point that somebody really said', async () => {
    // Line 2 of the call says it; the point quotes it.
    const r = pointsRig({
      model: pointsModel(() => answer({ points: [{ text: 'We will come back to pricing later', lines: [2] }] })),
    });
    const o = outside(r.wall, r.timers.now);
    for (const [who, text] of PRICING_CALL) {
      r.hear(text);
      o.step.hear({ who, text });
    }
    r.timers.advance(1_500);
    await r.step.settle();
    expect(r.of('screen.point')).toHaveLength(1);
    const run = await o.step.run();
    expect(run.status).toBe('candidates');
    expect(o.model.requests).toHaveLength(1);
    expect(o.refusals).toEqual([]);
  });
});
