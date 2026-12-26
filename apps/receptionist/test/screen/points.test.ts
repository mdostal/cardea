// s24-points, S24.30 (proposed D125 (2)): the points step runs on a pause of 1.5 seconds, at most every 45 seconds
// while people talk, never twice within 20 seconds; one model call with no tools and fixed rules, the call's lines
// as marked data. A scripted meeting with the fake model; invented text only.
import { describe, expect, it } from 'vitest';
import {
  POINTS_AGENDA_EVERY,
  POINTS_GAP_MS,
  POINTS_PAUSE_MS,
  POINTS_RULES_TEXT,
  POINTS_TICK_MS,
} from '../../src/screen/points.js';
import { answer, partsOf, pointsModel, pointsRig, SCREEN_MEETING } from './points-rig.js';

describe('the points step writes a point after a pause (S24.30)', () => {
  it('puts a point naming the line on the screen within 20 seconds of the pause end', async () => {
    const model = pointsModel(() =>
      answer({ points: [{ text: 'They want the pilot to start in March', lines: [1] }] }),
    );
    const r = pointsRig({ model });
    r.hear('We would like the pilot to start in March.');
    const pauseEnd = r.timers.now() + POINTS_PAUSE_MS;
    // Nothing runs before the pause is over.
    r.timers.advance(POINTS_PAUSE_MS - 1);
    expect(model.calls).toHaveLength(0);
    r.timers.advance(1);
    await r.step.settle();

    const points = r.of('screen.point');
    expect(points).toHaveLength(1);
    const [point] = points;
    expect(point?.audience).toBe('operator_only');
    expect(point?.meetingId).toBe(SCREEN_MEETING);
    expect(point?.data).toEqual({ pointId: 'p1', lines: [1] });
    expect(point?.untrusted.text).toMatchObject({
      text: 'They want the pilot to start in March',
      source: 'companion_note',
    });
    expect(Date.parse(point?.at ?? '')).toBeLessThanOrEqual(pauseEnd + 20_000);
    // The room keeps it for the screen and `screen.show`.
    expect(
      r.room
        .access('studio')
        .meeting(SCREEN_MEETING)
        ?.points.map((p) => p.id),
    ).toEqual(['p1']);
  });

  it('makes one model call with no tools and fixed rules, the lines as marked call text', async () => {
    const model = pointsModel(() => answer({}));
    const r = pointsRig({ model, agenda: ['Pilot dates'] });
    await r.say('The pilot could start in March.');
    expect(model.calls).toHaveLength(1);
    const [call] = model.calls;
    expect(call?.noTools).toBeDefined();
    expect('tools' in (call ?? {})).toBe(false);
    expect(JSON.stringify(call?.input)).toContain(POINTS_RULES_TEXT.split('\n')[0]?.slice(0, 40));
    const parts = partsOf(call);
    expect(parts).toContainEqual({ origin: 'party', text: '[1] The pilot could start in March.' });
    expect(parts).toContainEqual({ origin: 'memory', text: 'Agenda: Pilot dates' });
    // Nothing said in the call is in a part of any origin but `party`.
    expect(parts.filter((p) => p.text.includes('March')).every((p) => p.origin === 'party')).toBe(true);
  });

  it('runs at most every 45 seconds while people talk, never twice within 20 seconds', async () => {
    const model = pointsModel(() => answer({}));
    const r = pointsRig({ model });
    // Somebody talks on with no pause: a line every second for a minute and a half.
    for (let i = 0; i < 90; i++) {
      r.hear(`Line ${i} of a long explanation without a pause.`);
      r.timers.advance(1_000);
      await r.step.settle();
    }
    expect(model.calls.length).toBe(2);
    expect(POINTS_TICK_MS).toBe(45_000);

    // Pauses come quickly now: a run every pause, but never within 20 seconds of the last.
    const before = model.calls.length;
    for (let i = 0; i < 6; i++) {
      await r.say(`Short remark ${i}.`);
      r.timers.advance(3_000);
      await r.step.settle();
    }
    // 6 pauses over 27 seconds: at most two runs fit with a 20 second gap.
    expect(model.calls.length - before).toBeLessThanOrEqual(2);
    expect(POINTS_GAP_MS).toBe(20_000);
  });

  it('updates the agreed and open list on the first run and every fourth run after it', async () => {
    const model = pointsModel(() => answer({}));
    const r = pointsRig({ model });
    for (let i = 0; i < 2 * POINTS_AGENDA_EVERY + 1; i++) {
      await r.say(`Remark number ${i}.`);
      r.timers.advance(POINTS_GAP_MS);
      await r.step.settle();
    }
    const listRuns = model.calls.map((call) =>
      partsOf(call).some((p) => p.text.startsWith('This run: write points, update the agreed and open list')),
    );
    expect(listRuns).toEqual([true, false, false, false, true, false, false, false, true]);
  });

  it('stops for the rest of the call', async () => {
    const model = pointsModel(() => answer({ points: [{ text: 'Should never show', lines: [1] }] }));
    const r = pointsRig({ model });
    r.step.stop();
    await r.say('Anything at all.');
    expect(model.calls).toHaveLength(0);
    expect(r.of('screen.point')).toHaveLength(0);
  });
});
