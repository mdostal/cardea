// S18.11–S18.13 (s18-notice, PANT-3348): the inside step's limits are code. A fake model writes a note after
// every pause; no more than the limit are kept and none comes sooner than the gap. A note that repeats an earlier
// note, or a line already said, is dropped and the drop recorded. At the spend limit the step stops for the call
// and the operator's stream says so. The internal role may override each limit for itself (PANT-3493).
// Placeholder data only.
import { describe, expect, it } from 'vitest';
import type { CompanionNoteEvent, CompanionStateEvent } from '../../src/events/types.js';
import { insideAssistant } from '../../src/meetings/companion/inside.js';
import {
  NOTICE_GAP_SECONDS,
  NOTICE_NOTES,
  NOTICE_SPEND_CENTS,
  noticeLimitsOf,
} from '../../src/meetings/companion/notice.js';
import { noticeLimitsFor } from '../../src/meetings/companion/notice-sources.js';
import { defaultSettings } from '../../src/settings/presets.js';
import { meetingsOf, parseSettingsDocument } from '../../src/settings/schema.js';
import { readSettings } from '../../src/settings/service.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { settingsHome } from '../settings/helpers.js';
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

/** A receptionist's settings with these companion keys, validated as stored. */
const withCompanion = (companion: Record<string, unknown>) =>
  parseSettingsDocument({ ...defaultSettings(), meetings: { companion } });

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
    expect(states.at(-1)?.data).toMatchObject({ step: 'stopped', reason: 'notes_limit', notes: 3 });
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
    const model = fakeModel((_req, call) => ({ notes: answers.slice(call - 1, call) }));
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

describe('S18.13a (PANT-3493): the internal role overrides the limits for itself', () => {
  it("keeps at most the role's 2 notes while the meeting receptionist's value stays 5", async () => {
    const receptionist = meetingsOf(withCompanion({})).companion;
    const role = meetingsOf(withCompanion({ role_max_notes: 2 })).companion;
    expect(receptionist.notes_per_call).toBe(5);
    const limits = noticeLimitsOf(receptionist, role);
    expect(limits).toEqual({ notesPerCall: 2, gapSeconds: 90, spendCents: 25 });

    const model = fakeModel((_req, call) => ({ notes: [{ kind: 'question', text: noteFor(call), sources: ['b1'] }] }));
    const rig = insideRig({ model, sources: SOURCES, limits });
    for (let i = 0; i < 40; i++) await rig.say(`Point ${i} of the discussion goes here.`, 10_000);
    expect(notesOf(rig.events)).toHaveLength(2);
    expect(statesOf(rig.events).at(-1)?.data).toMatchObject({ step: 'stopped', reason: 'notes_limit', notes: 2 });

    // The receptionist's own value is untouched: without the role's override, the same meeting keeps 5.
    const plain = insideRig({
      model: fakeModel((_r, call) => ({ notes: [{ kind: 'question', text: noteFor(call), sources: ['b1'] }] })),
      sources: SOURCES,
      limits: noticeLimitsOf(receptionist),
    });
    for (let i = 0; i < 60; i++) await plain.say(`Point ${i} of the discussion goes here.`, 10_000);
    expect(notesOf(plain.events)).toHaveLength(5);
  });

  it("applies each limit the role sets, and the receptionist's value for each it leaves unset", () => {
    const receptionist = meetingsOf(
      withCompanion({ notes_per_call: 4, note_gap_seconds: 120, spend_cents: 50 }),
    ).companion;
    const gapOnly = meetingsOf(withCompanion({ role_gap_seconds: 300 }));
    expect(noticeLimitsOf(receptionist, gapOnly.companion)).toEqual({
      notesPerCall: 4,
      gapSeconds: 300,
      spendCents: 50,
    });
    const all = meetingsOf(withCompanion({ role_max_notes: 0, role_gap_seconds: 30, role_spend_cents: 200 }));
    expect(noticeLimitsOf(receptionist, all.companion)).toEqual({ notesPerCall: 0, gapSeconds: 30, spendCents: 200 });
    expect(noticeLimitsOf(receptionist, undefined)).toEqual({ notesPerCall: 4, gapSeconds: 120, spendCents: 50 });
  });

  it("holds the role's values to the same ranges", () => {
    for (const companion of [
      { role_max_notes: 13 },
      { role_max_notes: -1 },
      { role_gap_seconds: 29 },
      { role_gap_seconds: 601 },
      { role_spend_cents: 4 },
      { role_spend_cents: 201 },
      { role_spend_cents: 2.5 },
    ]) {
      expect(() => withCompanion(companion)).toThrow();
    }
  });

  it("reads the override from the internal role's own settings, not the meeting receptionist's", async () => {
    const h = await settingsHome();
    await h.add('team');
    const atTerminal = {
      confirm: async () => true,
      isTerminal: true,
      ask: async (text: string) => /^Type "(.+?)"/.exec(text)?.[1] ?? 'yes',
    };
    for (const argv of [
      ['assistants', 'set', 'iris', '--name', 'Iris'],
      ['roles', 'assign', 'team', '--audience', 'inside', '--default', 'iris'],
      ['settings', 'set', 'team', 'meetings.companion.role_max_notes', '2'],
    ]) {
      const run = await h.run(argv, atTerminal);
      expect(run.err, argv.join(' ')).toBe('');
    }
    const inside = await insideAssistant(h.home);
    expect(inside?.role).toBe('team');

    const studio = await openReceptionistFile(h.home, 'studio' as Slug);
    try {
      const companion = meetingsOf((await readSettings(studio.store)).document).companion;
      expect(companion.notes_per_call).toBe(5);
      const meeting = { slug: 'studio' as Slug, store: studio.store, companion };
      expect(await noticeLimitsFor(h.home, meeting, inside)).toEqual({
        notesPerCall: 2,
        gapSeconds: 90,
        spendCents: 25,
      });
      // Without an internal role there is nothing to override.
      expect(await noticeLimitsFor(h.home, meeting, undefined)).toEqual({
        notesPerCall: 5,
        gapSeconds: 90,
        spendCents: 25,
      });
    } finally {
      await studio.close();
    }

    // `default` drops the override and the meeting receptionist's value applies again.
    expect(
      (await h.run(['settings', 'set', 'team', 'meetings.companion.role_max_notes', 'default'], atTerminal)).err,
    ).toBe('');
    const again = await openReceptionistFile(h.home, 'studio' as Slug);
    try {
      const companion = meetingsOf((await readSettings(again.store)).document).companion;
      expect(
        (await noticeLimitsFor(h.home, { slug: 'studio' as Slug, store: again.store, companion }, inside)).notesPerCall,
      ).toBe(5);
    } finally {
      await again.close();
    }
  });
});
