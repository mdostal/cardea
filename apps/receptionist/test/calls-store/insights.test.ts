// PANT-3892: `insights.show` over several receptionists. Every figure is the count of `conversations.list` with the
// same filters, the calls of every step and hour too, together and for each; the wall of a limited caller; tests left
// out; no score under 20 conversations; and what is not counted is named, never 0. Fictional numbers only.
import { writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hourAt, zoneStretches } from '../../src/brief/clock.js';
import { FIGURE_NAMES, FIGURES } from '../../src/calls/insights.js';
import type { CallWrite } from '../../src/calls/sqlite-store.js';
import type { Slug } from '../../src/store/slug.js';
import { receptionistDbPath } from '../store/fixtures.js';
import { type Ask, asking, homeAcross, missedCall, phoneCall } from './across.js';
import { type Fixture, facts, seed } from './fixtures.js';

const ZONE = 'America/New_York';
const NOW = '2026-11-04T17:30:00.000Z';
const CALLER = '+14155550123';

interface Figures extends Record<string, number | null> {
  people: number;
  talked_seconds: number;
  score: number | null;
}
interface Counted {
  answered: number;
  missed: number;
}
interface Insights {
  period: { since: string | null; until: string; time_zone: string; first_at: string | null };
  before: { since: string; until: string } | null;
  receptionists: { receptionist: string; figures: Figures; before: Figures | null }[];
  total: { figures: Figures; before: Figures | null };
  over_time: { step: string; parts: ({ since: string; until: string } & Counted)[] };
  by_hour: ({ from_hour: number; to_hour: number } & Counted)[];
  min_scored: number;
  not_counted: string[];
  not_read: string[];
}

const show = async (ask: Ask, input: Record<string, unknown> = {}) =>
  (await ask('insights.show', { time_zone: ZONE, ...input })) as Insights;
/** How many rows the list has, page after page, and the count it says. */
async function listed(ask: Ask, input: Record<string, unknown>): Promise<number> {
  const { types } = input as { types?: string[] };
  let rows = 0;
  let cursor: string | null = null;
  let said = 0;
  do {
    const page = (await ask('conversations.list', {
      time_zone: ZONE,
      limit: 7,
      ...input,
      ...(cursor === null ? {} : { cursor }),
    })) as { conversations: unknown[]; counts: Record<string, number>; next: string | null };
    rows += page.conversations.length;
    said = page.counts[types?.[0] ?? 'all'] ?? -1;
    cursor = page.next;
  } while (cursor !== null);
  expect(said).toBe(rows);
  return rows;
}
const refusal = async (made: Promise<unknown>) =>
  String(((await made.then(() => undefined).catch((error: unknown) => error)) as Error)?.message);

/** A phone call that ended at `ended`, two minutes long. */
function ended(id: string, ended: string, contact: string, over: Partial<CallWrite> & { line?: string } = {}) {
  const { line = 'ln_main', ...rest } = over;
  const base = phoneCall({ id, minute: 0, contact, from: CALLER, line });
  const started = new Date(Date.parse(ended) - 120_000).toISOString();
  return { ...base, endedAt: ended, facts: facts({ startedAt: started, channelId: 'channel.phone-plivo' }), ...rest };
}
const on = (channelId: string, end: string) =>
  facts({ startedAt: new Date(Date.parse(end) - 60_000).toISOString(), channelId });

const run = async (f: Fixture, name: string, sql: string, values: unknown[] = []) =>
  (await f.stores.get(f.slugs[name] as Slug)).run(sql, values);

/**
 * Two receptionists of a studio and one of another company, with one of everything, over the night the clock of New
 * York went back (2026-11-01), so a day of 25 hours is in it.
 */
async function busyHouse(): Promise<Fixture> {
  const f = await homeAcross({ front: 'Example Studio', sales: 'Example Studio', bikes: 'Sample Bikes' });
  const message = phoneCall({ id: 'f1', minute: 0, contact: 'ct_a', from: CALLER, name: 'Robin Example' });
  const { ends: _none, ...bare } = ended('x', '2026-11-02T10:00:00.000Z', 'ct_x');
  await seed(f, 'front', [
    {
      ...message,
      ...ended('f1', '2026-11-02T15:00:00.000Z', 'ct_a'),
      outcome: message.outcome,
      message: message.message,
    },
    ended('f2', '2026-11-01T04:30:00.000Z', 'ct_b', {
      outcome: { kind: 'forwarded', targetId: 'owner', mode: 'cold', reached: 'yes' },
    }),
    ended('f3', '2026-11-02T04:30:00.000Z', 'ct_b', {
      outcome: { kind: 'forwarded', targetId: 'owner', mode: 'cold', reached: 'unknown' },
      line: 'ln_side',
    }),
    ended('f4', '2026-11-04T16:00:00.000Z', 'ct_c', { outcome: { kind: 'ended', why: 'caller_hung_up' } }),
    ended('f5', '2026-11-03T16:00:00.000Z', 'ct_none', { ends: { from: null, line: 'ln_main' } }),
    // A test in the terminal, and one on the Talk page: in no figure.
    { ...bare, callId: 'f6', facts: on('channel.console', bare.endedAt) },
    { ...bare, callId: 'f7', facts: on('channel.local', bare.endedAt) },
    // The days before.
    ended('f8', '2026-10-27T15:00:00.000Z', 'ct_a'),
    // The same days before, but later on the day than it is now.
    ended('f9', '2026-10-28T20:00:00.000Z', 'ct_a'),
  ]);
  await seed(f, 'sales', [
    ended('s1', '2026-11-03T14:00:00.000Z', 'ct_a'),
    { ...bare, callId: 's2', contactId: 'ct_d', facts: on('channel.chat', bare.endedAt) },
    {
      ...bare,
      callId: 's3',
      facts: { ...on('channel.phone-plivo', bare.endedAt), meeting: { id: 'meet-1', leaveReason: 'ended' as never } },
    },
  ]);
  await seed(f, 'bikes', [ended('b1', '2026-11-03T14:10:00.000Z', 'ct_a')]);
  await missedCall(f, 'bikes', 'b2', 0, 'ct_e');
  await run(f, 'bikes', "update calls set started_at = ?, ended_at = ?, line_id = 'ln_main' where id = 'b2'", [
    '2026-11-04T01:15:00.000Z',
    '2026-11-04T01:15:00.000Z',
  ]);
  // Booked in the call of f1; another that waits for a yes, and one the operator made, are not.
  for (const [id, state, origin] of [
    ['k1', 'booked', 'caller'],
    ['k2', 'requested', 'caller'],
    ['k3', 'booked', 'operator'],
  ]) {
    await run(
      f,
      'front',
      `insert into booking_requests (id, contact_id, event_type_id, slot_start, state, attendee_name,
         attendee_time_zone, created_at, updated_at, origin) values (?, ?, 'e', ?, ?, 'Robin Example', 'UTC', ?, ?, ?)`,
      [
        id,
        id === 'k1' ? 'ct_a' : 'ct_c',
        NOW,
        state,
        ...Array(2).fill(id === 'k1' ? '2026-11-02T14:59:00.000Z' : '2026-11-04T15:59:00.000Z'),
        origin,
      ],
    );
  }
  const item = `insert into call_action_items (call_id, idx, text, owner, kind, due, done_at) values (?, ?, 'x', 'operator', 'request', ?, ?)`;
  await run(f, 'front', item, ['f1', 0, '2026-11-03', null]);
  await run(f, 'front', item, ['f1', 1, null, null]);
  await run(f, 'front', item, ['f2', 0, '2026-11-04', null]);
  await run(f, 'front', item, ['f4', 0, '2026-11-01', NOW]);
  // Notes from before items were rows.
  await run(f, 'front', "update call_notes set state = 'written', result = ? where call_id = 'f3'", [
    JSON.stringify({ topics: [], actions: [{ text: 'x', owner: 'operator' }] }),
  ]);
  for (const [name, id, rating] of [
    ['front', 'f1', 'good'],
    ['front', 'f2', 'needs_work'],
    ['sales', 's3', 'good'],
  ] as const) {
    await run(f, name, 'insert into call_reviews (call_id, rating, reviewed_at, updated_at) values (?, ?, ?, ?)', [
      id,
      rating,
      NOW,
      NOW,
    ]);
  }
  await score(f, 'front', ['f1', 'f6'], 80);
  return f;
}
async function score(f: Fixture, name: string, ids: readonly string[], value: number) {
  for (const id of ids)
    await run(
      f,
      name,
      "insert into call_scores (call_id, score, judge_model, judged_at, result) values (?, ?, 'm', ?, '{}')",
      [id, value, NOW],
    );
}

/** Every number of the answer against the list, or the people, with the same filters. */
async function proven(ask: Ask, input: Record<string, unknown>) {
  const all = await show(ask, input);
  const whole = { ...all.period, slugs: undefined };
  expect(whole.time_zone).toBe(ZONE);
  const check = async (figures: Figures, filter: Record<string, unknown>, what: string) => {
    for (const name of FIGURE_NAMES) {
      const { type, only }: { type?: string; only?: string } = FIGURES[name];
      const rows = await listed(ask, { ...filter, ...(type ? { types: [type] } : {}), ...(only ? { only } : {}) });
      expect(figures[name], `${name}, ${what}`).toBe(rows);
    }
    const { limit: _limit, ...own } = filter as { limit?: number };
    const people = (await ask('conversations.people', own)) as { total: number; withheld: { calls: number } };
    expect(figures.people, `people, ${what}`).toBe(people.total);
    expect(figures.withheld, `withheld, ${what}`).toBe(people.withheld.calls);
  };
  await check(all.total.figures, input, 'together');
  if (all.before && all.total.before) await check(all.total.before, { ...input, ...all.before }, 'together before');
  for (const { receptionist, figures, before } of all.receptionists) {
    await check(figures, { ...input, slugs: [receptionist] }, receptionist);
    if (all.before && before)
      await check(before, { ...input, slugs: [receptionist], ...all.before }, `${receptionist} before`);
  }
  for (const [parts, filterOf] of [
    [all.over_time.parts, (one: Record<string, unknown>) => ({ since: one.since, until: one.until })],
    [all.by_hour, (one: Record<string, unknown>) => ({ from_hour: one.from_hour, to_hour: one.to_hour })],
  ] as const) {
    let calls = 0;
    for (const one of parts) {
      const filter = { ...input, ...filterOf({ ...one }) };
      const missed = await listed(ask, { ...filter, types: ['missed'] });
      const answered = await listed(ask, { ...filter, types: ['call'], only: 'answered' });
      expect([one.answered, one.missed], JSON.stringify(filterOf({ ...one }))).toEqual([answered, missed]);
      calls += one.answered + one.missed;
    }
    // Nothing falls between two steps.
    expect(calls).toBe(all.total.figures.calls);
  }
  return all;
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOW) }));
afterEach(() => vi.useRealTimers());

const WEEK = { since: '2026-10-29T04:00:00.000Z' };

describe('insights.show (PANT-3892)', () => {
  it('every figure is the count of conversations.list with the same filters', async () => {
    const f = await busyHouse();
    const ask = asking(f);
    const week = await proven(ask, WEEK);
    // What the figures are, by hand, so that both cannot be wrong alike.
    expect(week.total.figures).toEqual({
      conversations: 10,
      calls: 8,
      answered: 7,
      missed: 1,
      withheld: 1,
      put_through: 2,
      reached: 1,
      hung_up: 1,
      messages: 1,
      unread: 1,
      meetings: 1,
      typed: 1,
      booked: 1,
      follow_ups: 3,
      follow_ups_late: 1,
      scored: 1,
      rated_good: 2,
      rated_needs_work: 1,
      // ct_a called two of one company and another company: two people.
      people: 5,
      talked_seconds: 7 * 120 + 2 * 60,
      score: null,
    });
    expect(week.receptionists.map((one) => [one.receptionist, one.figures.conversations])).toEqual([
      ['bikes', 2],
      ['front', 5],
      ['sales', 3],
    ]);
    // Seven days with today not over: the seven before, up to the same time by the clock, which had changed since.
    expect(week.before).toEqual({ since: '2026-10-22T04:00:00.000Z', until: '2026-10-28T16:30:00.000Z' });
    expect(week.total.before).toMatchObject({ conversations: 1, calls: 1, people: 1 });
    expect(week.over_time).toMatchObject({ step: 'day' });
    expect(week.over_time.parts).toHaveLength(7);
    // The day the clock went back has 25 hours, and both calls at half past eleven or midnight are on their own day.
    expect(week.over_time.parts[3]).toEqual({
      since: '2026-11-01T04:00:00.000Z',
      until: '2026-11-02T05:00:00.000Z',
      answered: 2,
      missed: 0,
    });
    expect(week.by_hour[0]).toMatchObject({ from_hour: 0, to_hour: 2, answered: 1 });
    expect(week.by_hour[10]).toMatchObject({ from_hour: 20, answered: 0, missed: 1 });

    await proven(ask, { ...WEEK, line: 'ln_side' });
    await proven(ask, { since: '2026-11-03T05:00:00.000Z', until: '2026-11-04T05:00:00.000Z' });
    const ever = await proven(ask, {});
    expect(ever).toMatchObject({ before: null, total: { before: null } });
    expect(ever.over_time.parts[0]?.since).toBe('2026-10-27T04:00:00.000Z');
  });

  it('gives longer times in weeks and months, from the first conversation on', async () => {
    const f = await homeAcross({ front: 'Example Studio' });
    await seed(f, 'front', [
      ended('a', '2026-03-10T15:00:00.000Z', 'ct_a'),
      ended('b', '2026-10-31T15:00:00.000Z', 'ct_a'),
    ]);
    const ask = asking(f);
    const months = await proven(ask, { since: '2020-01-01T05:00:00.000Z' });
    expect(months.over_time.step).toBe('month');
    expect(months.over_time.parts).toHaveLength(9);
    expect(months.over_time.parts[0]).toMatchObject({
      since: '2026-03-10T04:00:00.000Z',
      until: '2026-04-01T04:00:00.000Z',
    });
    const weeks = await proven(ask, { since: '2026-08-01T04:00:00.000Z' });
    expect(weeks.over_time.step).toBe('week');
    expect(weeks.over_time.parts).toHaveLength(14);
    // Eleven days with both ends given: a day each, however long ago the first conversation was.
    const days = await proven(ask, { since: '2026-03-05T05:00:00.000Z', until: '2026-03-16T04:00:00.000Z' });
    expect(days.over_time).toMatchObject({ step: 'day' });
    expect(days.over_time.parts).toHaveLength(11);
  });

  it('shows no score under 20 scored conversations, and leaves tests out of it', async () => {
    const f = await homeAcross({ front: 'Example Studio' });
    const calls = Array.from({ length: 20 }, (_, n) => ended(`c${n}`, '2026-11-03T15:00:00.000Z', `ct_${n}`));
    const test = {
      ...ended('t', '2026-11-03T15:00:00.000Z', 'ct_t'),
      facts: on('channel.console', '2026-11-03T15:00:00.000Z'),
    };
    await seed(f, 'front', [...calls, test]);
    await score(f, 'front', [...calls.slice(0, 19).map(({ callId }) => callId), 't'], 60);
    const ask = asking(f);
    expect((await show(ask)).total.figures).toMatchObject({ scored: 19, score: null });
    await score(f, 'front', ['c19'], 100);
    const { total, receptionists, min_scored } = await show(ask);
    expect(total.figures).toMatchObject({ scored: 20, score: 62 });
    expect(receptionists[0]?.figures.score).toBe(62);
    expect(min_scored).toBe(20);
  });

  it('needs read only, holds nothing a caller said, and stops at the reach of the caller', async () => {
    const f = await busyHouse();
    const read = asking(f, undefined, ['read']);
    const text = JSON.stringify(await show(read));
    for (const hidden of ['Robin', '4155550123', 'ct_a', 'call back']) expect(text).not.toContain(hidden);

    const limited = asking(f, ['front'], ['read']);
    const own = await show(limited);
    expect(own.receptionists.map(({ receptionist }) => receptionist)).toEqual(['front']);
    expect(own.total.figures.calls).toBe(7);
    // Not even the time of somebody else's first conversation.
    expect(own.period.first_at).toBe('2026-10-27T15:00:00.000Z');
    const out = await refusal(show(limited, { slugs: ['bikes'] }));
    expect(out).toBe((await refusal(show(limited, { slugs: ['nobody'] }))).replace('nobody', 'bikes'));
    expect(out).toContain('There is no receptionist bikes');
    expect(await refusal(asking(f, undefined, ['write'])('insights.show', {}))).toContain('forbidden');
  });

  it('names what it does not count and whom it could not read; a new install has no period before', async () => {
    const f = await homeAcross({ front: 'Example Studio', broken: 'Example Studio' });
    writeFileSync(receptionistDbPath(f.home, 'broken'), 'this is no database');
    const fresh = await show(asking(f), WEEK);
    expect(fresh).toMatchObject({ not_read: ['broken'], before: null, period: { first_at: null } });
    expect(fresh.receptionists.map(({ receptionist }) => receptionist)).toEqual(['front']);
    expect(fresh.not_counted).toEqual(
      expect.arrayContaining(['mail', 'linkedin', 'bookings_elsewhere', 'callback_time']),
    );
    expect(Object.keys(fresh.total.figures)).not.toEqual(expect.arrayContaining(['mail']));
    expect((await show(asking(f))).over_time.parts).toEqual([]);
  });

  it('refuses a time that ends before it starts, hours the wrong way round and a clock that does not exist', async () => {
    const ask = asking(await homeAcross({ front: 'Example Studio' }));
    expect(await refusal(show(ask, { since: NOW, until: WEEK.since }))).toContain('later than the time to start');
    expect(await refusal(listed(ask, { from_hour: 9, to_hour: 9 }))).toContain('later than the hour to start');
    expect(await refusal(show(ask, { time_zone: 'Nowhere/Else' }))).toContain('time zone');
  });
});

describe('the clock of a zone over a time (PANT-3892)', () => {
  it('has one stretch for each change, and none where the clock never changes', () => {
    const from = Date.parse('2026-01-01T00:00:00Z');
    const to = Date.parse('2027-01-01T00:00:00Z');
    const york = zoneStretches(from, to, ZONE);
    expect(york.map(({ minutes }) => minutes)).toEqual([-300, -240, -300]);
    expect(york.map(({ until }) => until && new Date(until).toISOString())).toEqual([
      '2026-03-08T07:00:00.000Z',
      '2026-11-01T06:00:00.000Z',
      null,
    ]);
    expect(zoneStretches(from, to, 'Asia/Kolkata')).toEqual([{ until: null, minutes: 330 }]);
    expect(hourAt(Date.parse('2026-11-01T05:59:59Z'), york)).toBe(1);
    expect(hourAt(Date.parse('2026-11-01T06:00:00Z'), york)).toBe(1);
  });
});
