// S18.11–S18.13 (s18-notice, PANT-3348): the inside step's limits are code. A fake model writes a note after
// every pause; no more than the limit are kept and none comes sooner than the gap. A note that repeats an earlier
// note, or a line already said, is dropped and the drop recorded. At the spend limit the step stops for the call
// and the operator's stream says so. Placeholder data only.
import { describe, expect, it } from 'vitest';
import type { CompanionNoteEvent, CompanionStateEvent } from '../../src/events/types.js';
import { NOTICE_GAP_SECONDS, NOTICE_NOTES, NOTICE_SPEND_CENTS } from '../../src/meetings/companion/notice.js';
import { fakeModel, insideRig } from './rig.js';

const SOURCES = { brief: ['The budget for the pilot is fixed for this quarter.'], agenda: ['Pilot'], knowledge: [] };
const WORDS = [
  'invoice',
  'warranty',
  'onboarding',
  'licence',
  'hardware',
  'training',
  'deadline',
  'security',
  'migration',
  'staffing',
  'shipping',
  'insurance',
  'feedback',
  'language',
  'branding',
  'workshop',
  'calendar',
  'printing',
  'catering',
  'parking',
];
const noteFor = (i: number) => `Ask them about ${WORDS[i % WORDS.length]} ${WORDS[(i + 7) % WORDS.length]} timing.`;

const notesOf = (events: readonly unknown[]) =>
  (events as (CompanionNoteEvent | CompanionStateEvent)[]).filter(
    (e): e is CompanionNoteEvent => e.type === 'companion.note',
  );
const statesOf = (events: readonly unknown[]) =>
  (events as (CompanionNoteEvent | CompanionStateEvent)[]).filter(
    (e): e is CompanionStateEvent => e.type === 'companion.state',
  );

describe('S18.11: notes per call and the gap between them', () => {
  it('keeps no more than the limit, none sooner than the gap, then stops calling the model', async () => {
    const model = fakeModel((_req, call) => ({ notes: [{ kind: 'question', text: noteFor(call), sources: ['b1'] }] }));
    const rig = insideRig({ model, sources: SOURCES, limits: { notesPerCall: 3, gapSeconds: 60 } });
    // A line every 10 seconds, each followed by a pause, for five minutes.
    for (let i = 0; i < 30; i++) await rig.say(`Point ${i} of the discussion goes here.`, 10_000);

    const kept = notesOf(rig.events);
    expect(kept).toHaveLength(3);
    const at = kept.map((e) => Date.parse(e.at));
    for (let i = 1; i < at.length; i++) expect((at[i] ?? 0) - (at[i - 1] ?? 0)).toBeGreaterThanOrEqual(60_000);
    const states = statesOf(rig.events);
    expect(states.filter((e) => e.data.step === 'dropped' && e.data.reason === 'gap').length).toBeGreaterThan(0);
    expect(states.at(-1)?.data).toEqual({ step: 'stopped', reason: 'notes_limit', notes: 3, spentCents: 0 });
    const callsAtStop = model.calls.length;
    await rig.say('One more point after the limit.');
    expect(model.calls).toHaveLength(callsAtStop);
  });

  it('holds each limit to its range, and 0 notes means it never calls the model', async () => {
    expect([NOTICE_NOTES, NOTICE_GAP_SECONDS, NOTICE_SPEND_CENTS]).toEqual([
      { default: 5, min: 0, max: 12 },
      { default: 90, min: 30, max: 600 },
      { default: 25, min: 5, max: 200 },
    ]);
    const model = fakeModel(() => ({ notes: [{ kind: 'fact', text: noteFor(1), sources: ['b1'] }] }));
    const off = insideRig({ model, sources: SOURCES, limits: { notesPerCall: 0 } });
    await off.say('Anything at all.');
    expect(model.calls).toHaveLength(0);
    // A gap below its range is held at 30 seconds.
    const fast = insideRig({
      model: fakeModel((_r, call) => ({ notes: [{ kind: 'fact', text: noteFor(call), sources: ['b1'] }] })),
      sources: SOURCES,
      limits: { notesPerCall: 12, gapSeconds: 1 },
    });
    for (let i = 0; i < 6; i++) await fast.say(`Point ${i} of the discussion goes here.`, 10_000);
    const at = notesOf(fast.events).map((e) => Date.parse(e.at));
    expect(at.length).toBeGreaterThan(1);
    for (let i = 1; i < at.length; i++) expect((at[i] ?? 0) - (at[i - 1] ?? 0)).toBeGreaterThanOrEqual(30_000);
  });
});

describe('S18.12: repeats are dropped, and the drop is recorded', () => {
  it('drops a note that repeats an earlier note, or a line already said, or names no source', async () => {
    const answers = [
      { kind: 'fact' as const, text: 'The pilot budget is fixed for this quarter.', sources: ['b1'] },
      // The same note again, reworded a little.
      { kind: 'fact' as const, text: 'Pilot budget fixed this quarter, remember.', sources: ['b1'] },
      // What somebody already said in the meeting.
      { kind: 'question' as const, text: 'Shipping dates slipped because the warehouse moved.', sources: ['t2'] },
      // A source it was never given.
      { kind: 'fact' as const, text: 'Their parent company is buying a competitor.', sources: ['b9', 'k:unknown'] },
      { kind: 'fact' as const, text: 'Nobody has said who signs the order.', sources: [] },
    ];
    const model = fakeModel((_req, call) => ({ notes: call <= answers.length ? [answers[call - 1]!] : [] }));
    const rig = insideRig({ model, sources: SOURCES, limits: { gapSeconds: 30 } });
    await rig.say('Hello all, shall we start with the pilot?', 40_000);
    await rig.say('Our shipping dates slipped because the warehouse moved.', 40_000);
    await rig.say('Understood, that happens.', 40_000);
    await rig.say('Let us look at the order next.', 40_000);
    await rig.say('Who would sign it on your side?', 40_000);

    expect(notesOf(rig.events).map((e) => e.untrusted?.note?.text)).toEqual([answers[0]?.text]);
    expect(
      statesOf(rig.events)
        .filter((e) => e.data.step === 'dropped')
        .map((e) => e.data.step === 'dropped' && e.data.reason),
    ).toEqual(['repeat_note', 'already_said', 'no_source', 'no_source']);
  });
});

describe('S18.13: the spend limit', () => {
  it('stops the step for the call when the spend limit is reached, and the stream says so', async () => {
    // 10,000 input and 2,500 output tokens: 20,000 units, two cents a call.
    const model = fakeModel(() => ({ notes: [] }), { inputTokens: 10_000, outputTokens: 2_500 });
    const rig = insideRig({ model, sources: SOURCES, limits: { spendCents: 5 } });
    for (let i = 0; i < 10; i++) await rig.say(`Point ${i} of the discussion goes here.`, 10_000);

    expect(model.calls).toHaveLength(3);
    expect(rig.step.stopped).toBe('spend_limit');
    const stop = statesOf(rig.events).at(-1);
    expect(stop?.audience).toBe('operator_only');
    expect(stop?.data).toEqual({ step: 'stopped', reason: 'spend_limit', notes: 0, spentCents: 6 });
    expect(statesOf(rig.events).filter((e) => e.data.step === 'stopped')).toHaveLength(1);
  });
});
