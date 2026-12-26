// s24-points, S24.31: code drops what the model wrote that it was not given, each recorded with its reason on the
// operator's stream: a point naming no line it was given (`none`), a repeat (`repeat`), a point whose lines are older
// than 120 seconds when the model answers (`stale`), and a candidate nobody said (`not_heard`). Invented text only.
import { describe, expect, it } from 'vitest';
import { POINTS_GAP_MS, POINTS_PAUSE_MS, POINTS_STALE_MS } from '../../src/screen/points.js';
import { answer, pointsModel, pointsRig } from './points-rig.js';

describe('the points step drops what it was not given, with a reason (S24.31)', () => {
  it('drops a point naming no given line, a repeat and a point about lines 130 seconds old', async () => {
    const replies = [
      answer({ points: [{ text: 'The rollout starts with the first team in spring', lines: [1] }] }),
      answer({
        points: [
          // Line 9 was never given to this run.
          { text: 'Somebody promised a discount', lines: [9] },
          { text: 'Rollout starts with the first team in spring', lines: [2] },
        ],
      }),
      answer({ points: [{ text: 'Training sessions run in the same weeks', lines: [3] }] }),
    ];
    const model = pointsModel((_req, call) => replies[call - 1] ?? answer({}));
    const r = pointsRig({ model });

    await r.say('The rollout starts with the first team in spring.');
    r.timers.advance(POINTS_GAP_MS);
    await r.say('Yes, the first team goes first.');
    r.timers.advance(POINTS_GAP_MS);

    // The model takes 130 seconds to answer about the third line.
    model.hold();
    r.hear('The training sessions run in the same weeks.');
    r.timers.advance(POINTS_PAUSE_MS);
    expect(model.calls).toHaveLength(3);
    r.timers.advance(130_000);
    expect(130_000).toBeGreaterThan(POINTS_STALE_MS);
    model.release();
    await r.step.settle();

    expect(r.drops()).toEqual([
      ['point', 'none'],
      ['point', 'repeat'],
      ['point', 'stale'],
    ]);
    expect(r.step.points.map((p) => p.text)).toEqual(['The rollout starts with the first team in spring']);
    expect(r.of('screen.point')).toHaveLength(1);
    // A drop names what and why, never the text.
    for (const event of r.of('screen.state').filter((e) => e.data.dropped !== undefined)) {
      expect(event.audience).toBe('operator_only');
      expect(event.data).toMatchObject({ step: 'points', state: 'running' });
      expect(JSON.stringify(event)).not.toMatch(/discount|rollout|training/i);
    }
  });

  it('drops a candidate that is not a word or host of a line it names, and keeps one that is', async () => {
    const model = pointsModel(() =>
      answer({
        candidates: [
          { text: 'https://example-studio.test/', lines: [1] },
          { text: 'Northwind Partners', lines: [1] },
          { text: 'Example Studio', lines: [7] },
          { text: 'example-studio.test', lines: [1] },
        ],
      }),
    );
    const r = pointsRig({ model });
    await r.say('Our site is example-studio.test if you want the details.');
    expect(r.of('screen.candidate').map((e) => [e.data, e.untrusted.text?.text, e.untrusted.text?.source])).toEqual([
      [{ candidateId: 'c1', lines: [1] }, 'example-studio.test', 'party'],
    ]);
    expect(r.drops()).toEqual([
      ['candidate', 'not_heard'],
      ['candidate', 'none'],
      ['candidate', 'repeat'],
    ]);
  });

  it('drops an item naming no given line', async () => {
    const model = pointsModel(() => answer({ items: [{ kind: 'open', text: 'Who signs the contract', lines: [4] }] }));
    const r = pointsRig({ model });
    await r.say('We still need to settle a few things.');
    expect(r.of('screen.agenda')).toHaveLength(0);
    expect(r.drops()).toEqual([['item', 'none']]);
  });
});
