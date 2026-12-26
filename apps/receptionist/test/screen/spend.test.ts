// s24-points, S24.34 (proposed D125 (4)): the call screen's one spend limit per call, `screen.spend_cents`, counted
// with `noticeCostCents`. At the limit no model step runs again in the call and `screen.state` says `spend_limit` for
// each; the listening gate, the room and the wall are untouched, so the operator's own notes keep working. Each step
// also has a cap on its runs in code. Invented text only.
import { describe, expect, it } from 'vitest';
import { createEventBus } from '../../src/events/bus.js';
import { SCREEN_STEPS, type ScreenStateEvent, untrustedText } from '../../src/events/types.js';
import { noticeCostCents } from '../../src/meetings/companion/notice.js';
import { POINTS_GAP_MS } from '../../src/screen/points.js';
import { createScreenSpend, SCREEN_STEP_RUNS } from '../../src/screen/spend.js';
import { SCREEN_SPEND_CENTS } from '../../src/settings/screen.js';
import { answer, pointsModel, pointsRig, SCREEN_MEETING, SCREEN_SLUG } from './points-rig.js';

// 24 cents a call by the internal estimate.
const USAGE = { inputTokens: 200_000, outputTokens: 10_000 };

describe('the screen spend limit (S24.34)', () => {
  it('stops every model step for the call at the limit, says spend_limit, and leaves own notes working', async () => {
    expect(noticeCostCents(USAGE)).toBe(24);
    const model = pointsModel(() => answer({}), USAGE);
    const r = pointsRig({ model, limitCents: 40 });
    await r.say('First remark.');
    r.timers.advance(POINTS_GAP_MS);
    await r.say('Second remark.');
    expect(model.calls).toHaveLength(2);

    const states = r.of('screen.state').filter((e) => e.data.spentCents !== undefined);
    // The band's running figure after the first call: 24 of 40.
    expect(states[0]?.data).toEqual({ step: 'points', state: 'running', spentCents: 24, limitCents: 40 });
    // At the limit: every step stopped with spend_limit.
    expect(states.slice(1).map((e: ScreenStateEvent) => e.data)).toEqual(
      SCREEN_STEPS.map((step) => ({ step, state: 'stopped', reason: 'spend_limit', spentCents: 48, limitCents: 40 })),
    );
    for (const event of states) expect(event.audience).toBe('operator_only');

    // No further model step runs in the call: not points, asks or lookups.
    for (let i = 0; i < 5; i++) {
      r.timers.advance(POINTS_GAP_MS);
      await r.say(`Later remark ${i}.`);
    }
    expect(model.calls).toHaveLength(2);
    const spend = r.room.spend(SCREEN_SLUG, SCREEN_MEETING, 40);
    for (const step of SCREEN_STEPS) expect(spend.may(step), step).toBe(false);
    expect(spend.stopped).toBe(true);

    // The room shows the spend for the band.
    expect(r.room.access(SCREEN_SLUG).meeting(SCREEN_MEETING)?.spend).toMatchObject({
      spentCents: 48,
      limitCents: 40,
      stopped: true,
    });

    // Own notes still work: the gate still listens, and a note is still registered with the wall and kept.
    expect(r.room.gate.may(SCREEN_SLUG, SCREEN_MEETING, 'points')).toBe(true);
    const NOTE = 'Remember to raise the onboarding timeline before we close';
    r.wall.register(NOTE);
    expect(r.wall.check({ transcript: [NOTE], knowledge: [], ask_about: [], own_lines: [] })).toBe('transcript');
    r.bus.publishCompanion({
      scopeId: SCREEN_SLUG,
      meetingId: SCREEN_MEETING,
      type: 'companion.note',
      audience: 'operator_only',
      data: { noteId: 'note-1', kind: 'question', sources: [{ kind: 'brief', ref: 'line-1' }] },
      untrusted: { note: untrustedText(NOTE, 'companion_note') },
    });
    expect(
      r.room
        .access(SCREEN_SLUG)
        .meeting(SCREEN_MEETING)
        ?.notes.map((n) => n.id),
    ).toEqual(['note-1']);
  });

  it('holds each step to its own cap on runs, and the others go on', () => {
    expect(SCREEN_STEP_RUNS).toEqual({ points: 60, ask: 20, lookup: 10 });
    const bus = createEventBus({ clock: { now: () => Date.now() } });
    const states: ScreenStateEvent[] = [];
    bus.subscribeScreen({ scopeId: SCREEN_SLUG }, (e) => {
      if (e.type === 'screen.state') states.push(e);
    });
    const spend = createScreenSpend(bus, { scopeId: SCREEN_SLUG, meetingId: SCREEN_MEETING }, 300);
    const tiny = { inputTokens: 10, outputTokens: 1 };
    for (let i = 0; i < SCREEN_STEP_RUNS.lookup; i++) spend.charge('lookup', tiny);
    expect(spend.may('lookup')).toBe(false);
    expect(spend.may('ask')).toBe(true);
    expect(spend.may('points')).toBe(true);
    expect(spend.stopped).toBe(false);
    expect(states.at(-1)?.data).toMatchObject({ step: 'lookup', state: 'stopped', reason: 'spend_limit' });
  });

  it('keeps the limit within 5 to 300 cents, 40 by default', () => {
    expect(SCREEN_SPEND_CENTS).toMatchObject({ default: 40, min: 5, max: 300 });
    const bus = createEventBus({ clock: { now: () => Date.now() } });
    const scope = { scopeId: SCREEN_SLUG, meetingId: SCREEN_MEETING };
    expect(createScreenSpend(bus, scope).limitCents).toBe(40);
    expect(createScreenSpend(bus, scope, 1).limitCents).toBe(5);
    expect(createScreenSpend(bus, scope, 10_000).limitCents).toBe(300);
  });
});
