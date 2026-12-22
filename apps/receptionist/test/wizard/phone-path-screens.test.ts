// PANT-3161 (walkthrough findings #1 and #5 of PANT-3147): the integrations are one checklist whose ticked
// boxes alone open a picker, the rarer ones under "More integrations"; meetings are asked once, no by
// default on the phone path, and their screens follow a yes only; every section step says where it is.
import type { Answers } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { buildWizardPlan, type PlanStep, progressTitle } from '../../src/wizard/plan.js';
import { presetOf } from '../../src/wizard/steps/core.js';
import { IDENTITY, testAdapter, testRegistry } from './support.js';

const INFO = [{ id: 'info', title: 'Nothing to set', help: 'Nothing to set.', fields: [] }];
const registry = testRegistry(
  ['calendar.test', 'booking.test', 'translation.test', 'contacts_sink.test'].map((id) =>
    testAdapter(id as `${string}.${string}`, INFO),
  ),
);
const PHONE = { ...IDENTITY, 'reach.phone': true } satisfies Answers;
const CALENDAR = { 'integrations.calendar': true, 'adapters.calendar': 'calendar.test' } satisfies Answers;
const MEETING_SCREENS = ['invitations', 'invite_address', 'meeting_opening_line', 'meeting_recording'];

const plan = (answers: Answers) => buildWizardPlan(registry, presetOf({ type: 'incoming-calls' }), answers);
const ids = (answers: Answers) => plan(answers).steps.map((step) => step.id);
const step = (answers: Answers, id: string): PlanStep | undefined =>
  plan(answers).steps.find((candidate) => candidate.id === id);
const field = (answers: Answers, name: string) =>
  plan(answers)
    .steps.flatMap((candidate) => candidate.fields)
    .find((candidate) => candidate.name === name);

describe('PANT-3161 wizard: integrations as one checklist', () => {
  it('shows the main integrations as boxes, unticked, and opens no picker until one is ticked', () => {
    const checklist = step(PHONE, 'integrations_connect');
    expect(checklist?.fields.map((f) => [f.name, f.display, f.default])).toEqual([
      ['integrations.calendar', 'checkbox', false],
      ['integrations.booking', 'checkbox', false],
      ['integrations.more', 'checkbox', false],
    ]);
    expect(ids(PHONE)).not.toContain('adapters.calendar');
    expect(ids(PHONE)).not.toContain('adapters.booking');

    const withCalendar = ids({ ...PHONE, 'integrations.calendar': true });
    expect(withCalendar).toContain('adapters.calendar');
    expect(withCalendar).not.toContain('adapters.booking');
  });

  it('keeps translation, notes, outreach and contacts under "More integrations", closed by default', () => {
    expect(ids(PHONE)).not.toContain('integrations_more');
    const more = step({ ...PHONE, 'integrations.more': true }, 'integrations_more');
    expect(more?.title).toBe('More integrations');
    expect(more?.fields.map((f) => [f.name, f.default])).toEqual([
      ['integrations.translation', false],
      ['integrations.contacts_sink', false],
    ]);
    // Closing "More integrations" again closes what was ticked under it.
    const closed = { ...PHONE, 'integrations.more': false, 'integrations.translation': true };
    expect(ids(closed)).not.toContain('adapters.translation');
    expect(ids({ ...closed, 'integrations.more': true })).toContain('adapters.translation');
  });

  it('reads an answers file written before the checklist: a chosen adapter ticks its box', () => {
    const old = { ...PHONE, 'adapters.calendar': 'calendar.test', 'adapters.translation': 'translation.test' };
    expect(field(old, 'integrations.calendar')?.default).toBe(true);
    expect(ids(old)).toContain('adapters.calendar');
    expect(ids(old)).toContain('integrations_more');
    expect(ids(old)).toContain('adapters.translation');
  });
});

describe('PANT-3161 wizard: meetings asked once', () => {
  it('defaults to no on the phone path and shows none of the meeting screens', () => {
    const answers = { ...PHONE, ...CALENDAR };
    const join = step(answers, 'meetings_join');
    expect(join?.fields.map((f) => [f.name, f.default])).toEqual([['meetings.join', false]]);
    expect(join?.title).toBe('Online meetings');
    for (const id of MEETING_SCREENS) expect(ids(answers)).not.toContain(id);
  });

  it('shows the participant audio provider notice only after opting into meetings', () => {
    const answers = { ...PHONE, ...CALENDAR };
    const notice = 'Google Meet participant audio goes to Google with Gemini Live or to OpenAI';
    for (const join of [false, true]) {
      const screens = plan({ ...answers, 'meetings.join': join }).steps;
      expect(screens.filter((screen) => screen.help?.includes(notice)).map((screen) => screen.id)).toEqual(
        join ? ['meeting_opening_line'] : [],
      );
    }
  });

  it('defaults to yes off the phone path, where meetings are what a calendar is for', () => {
    expect(field({ ...IDENTITY, ...CALENDAR }, 'meetings.join')?.default).toBe(true);
  });

  it('shows the meeting screens on yes, the opening line with the name filled in', () => {
    const answers = { ...PHONE, ...CALENDAR, 'meetings.join': true };
    const shown = ids(answers);
    expect(shown).toContain('invitations');
    expect(shown).toContain('meeting_opening_line');
    expect(shown).toContain('meeting_recording');
    expect(ids({ ...answers, 'meetings.select': 'attendee' })).toContain('invite_address');
    expect(step(answers, 'meeting_opening_line')?.help).toContain(
      'It will sound like: "Hello, this is Example Studio, an AI assistant answering for Example Studio."',
    );
  });

  it('reads an answers file written before the question: a meetings answer means yes', () => {
    const old = { ...PHONE, ...CALENDAR, 'meetings.select': 'all' };
    expect(field(old, 'meetings.join')?.default).toBe(true);
    expect(ids(old)).toContain('invitations');
  });
});

describe('PANT-3161 wizard: real progress', () => {
  it('numbers the shown steps of each section, and the count follows what is ticked', () => {
    const before = plan(PHONE).steps.filter((s) => s.section?.title === step(PHONE, 'choice.integrations')?.title);
    expect(before.map((s) => [s.id, s.section?.step, s.section?.of])).toEqual([
      ['choice.integrations', 1, 2],
      ['integrations_connect', 2, 2],
    ]);
    const answers = { ...PHONE, ...CALENDAR };
    const picker = step(answers, 'adapters.calendar');
    expect(picker?.section).toMatchObject({ step: 3, of: 5 });
    expect(progressTitle(picker as PlanStep)).toBe(`${picker?.section?.title} · step 3 of 5 · ${picker?.title}`);
  });

  it('gives every shown step of the phone section its place', () => {
    const result = plan(PHONE);
    const phone = result.steps.filter((s) => s.section?.title === step(PHONE, 'choice.phone')?.title);
    expect(phone.map((s) => `${s.section?.step}/${s.section?.of}`)).toEqual(['1/3', '2/3', '3/3']);
  });
});
