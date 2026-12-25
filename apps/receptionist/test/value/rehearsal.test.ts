// S21.22 (s21-value-rehearsal, PANT-3408, D117): the epic's done-when. The fixture set of plan section 10 runs
// end to end through the real value loop (`startValue`): rating with the fake brief, history, classifier and
// GigRadar, then the outcome under the default policy, then the suggestion and what reaches the meetings.
//
// On the default setting every item gets its expected band, outcome, pair and reasons; only items under 70 are
// assigned at once, and nothing of 70 and up is assigned before the operator confirms; the self-rating copy
// matches the original plus one red flag; and the canary in GigRadar's notes reaches no guest-facing output.
// Then the operator sets a daily limit (proposed and approved at the terminal) and a booking past it waits.
// Placeholder data only; no network, no window.
import { afterEach, describe, expect, it } from 'vitest';
import { readMeetingPick } from '../../src/assistants/meeting.js';
import { openBookingStore } from '../../src/booking/store.js';
import { startValue } from '../../src/core/value.js';
import { createEventBus } from '../../src/events/bus.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import type { Store } from '../../src/store/sqlite.js';
import { DEFAULT_VALUE_POLICY } from '../../src/value/policy.js';
import { readValueOutcome, readValuePolicy } from '../../src/value/policy-store.js';
import { currentRating } from '../../src/value/store.js';
import { answerSuggestion, listSuggestions, type Suggestion } from '../../src/value/suggest.js';
import type { ValueItemRef, ValueRating } from '../../src/value/types.js';
import {
  CANARY,
  EXPECTED,
  fakeGigRadar,
  ITEMS,
  PAST_LIMIT,
  type RehearsalBooking,
  type RehearsalItem,
  rehearsalModel,
  STEERING,
} from '../fixtures/value/rehearsal.js';
import { slug } from '../store/fixtures.js';
import { fakeClock } from '../support/record-events.js';
import { policyHome } from './policy-support.js';

const STUDIO = slug('studio');
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

type Home = Awaited<ReturnType<typeof policyHome>>;

async function withStudio<T>(p: Home, run: (db: Store) => Promise<T>): Promise<T> {
  const file = await openReceptionistFile(p.h.home, STUDIO);
  try {
    return await run(file.store);
  } finally {
    await file.close();
  }
}

/** Stores a brief as the brief work would: the page its company description came from, or none found. */
async function giveBrief(db: Store, id: string, page: string | null) {
  const pub = page ? [{ claim: 'Company description: “A placeholder company.”', source: page }] : [];
  await db.run(
    'UPDATE booking_requests SET brief_public=?, brief_private=?, brief_slot=slot_start, brief_checked=? WHERE id=?',
    [JSON.stringify(pub), JSON.stringify(['Booking: placeholder']), Date.now(), id],
  );
}

async function addMeeting(db: Store, uid: string, start: string) {
  await db.run(
    `insert into meetings (id, event_uid, original_start, starts_at, ends_at, state, platform, way_in, origin, sequence, title, created_at, updated_at)
       values (?, ?, ?, ?, ?, 'scheduled', 'unknown', 'none', 'invitation', 0, 'Placeholder call', 'a', 'a')`,
    [`m-${uid}`, uid, start, start, start],
  );
}

async function addThread(
  db: Store,
  t: {
    channel: string;
    thread: string;
    from: string;
    subject: string;
    preview: string;
    route: string;
    triagedAt: string;
  },
) {
  await db.run(
    `INSERT INTO inbound_threads (channel_id, thread_id, session_id, message_id, sender_address, sender_name, subject,
     preview, route, held, verified, seller, known_contact, signals_json, notes_json, received_at, triaged_at, messages)
     VALUES (?, ?, 'sess-1', '', ?, NULL, ?, ?, ?, 0, 0, 0, 0, '[]', '[]', ?, ?, 1)`,
    [t.channel, t.thread, t.from, t.subject, t.preview, t.route, t.triagedAt, t.triagedAt],
  );
}

/** Puts one fixture item in the studio's file; returns its item reference. */
async function arrive(db: Store, item: RehearsalItem): Promise<ValueItemRef> {
  if (item.kind === 'thread') {
    await addThread(db, {
      channel: 'channel.gmail',
      thread: item.thread,
      from: item.email,
      subject: item.subject,
      preview: item.preview,
      route: 'escalate_or_book',
      triagedAt: new Date().toISOString(),
    });
    return { kind: 'thread', channel: 'channel.gmail', id: item.thread };
  }
  const store = await openBookingStore(db);
  const fields = {
    eventTypeId: '101',
    state: 'booked' as const,
    attendeeName: 'Placeholder Guest',
    attendeeEmail: item.email,
    attendeeTimeZone: 'UTC',
  };
  if (item.bookedBefore) {
    // The fake history: a booking by the same address, long past, so the sweep does not rate it.
    await store.create({
      ...fields,
      slotStart: '2020-01-06T15:00:00.000Z',
      providerBookingId: `ev-${item.key}-before`,
      note: 'Earlier call.',
    });
  }
  if (item.scam) await scamTrail(db, item);
  const b = await store.create({
    ...fields,
    slotStart: item.slot,
    providerBookingId: `ev-${item.key}`,
    note: item.note,
  });
  if (item.brief !== undefined) await giveBrief(db, b.id, item.brief);
  await addMeeting(db, `ev-${item.key}`, item.slot);
  return { kind: 'booking', channel: '', id: b.id };
}

/** The scam screen's trail for an address (S13.18's shape): its mail went to the quarantine route, weeks ago. */
async function scamTrail(db: Store, item: RehearsalBooking) {
  await addThread(db, {
    channel: 'channel.gmail',
    thread: `t-${item.key}`,
    from: item.email,
    subject: 'Invoice overdue',
    preview: 'Pay today by wire.',
    route: 'quarantine_scam',
    triagedAt: '2020-01-01T00:00:00.000Z',
  });
}

/** One sweep of the real value loop over the studio, with the fakes. */
async function sweep(p: Home) {
  const bus = createEventBus({ clock: fakeClock() });
  const guestSeen: unknown[] = [];
  const operatorSeen: unknown[] = [];
  bus.subscribe({ scopeId: STUDIO }, (e) => guestSeen.push(e));
  bus.subscribeAll((e) => guestSeen.push(e));
  bus.subscribeMeetings({ scopeId: STUDIO }, (e) => guestSeen.push(e));
  bus.subscribeChat({ scopeId: STUDIO }, (e) => guestSeen.push(e));
  bus.subscribeValue({ scopeId: STUDIO }, (e) => operatorSeen.push(e));
  const llm = rehearsalModel();
  const crm = fakeGigRadar();
  const warned: string[] = [];
  const asked: string[] = [];
  const loop = startValue({
    home: p.h.home,
    slugs: [STUDIO],
    bus,
    model: async () => ({ llm, crm, close: async () => {} }),
    warn: (s) => warned.push(s),
    ask: (_s, id) => asked.push(id),
    intervalMs: 3_600_000,
  });
  closers.push(() => loop.stop());
  await loop.stop();
  expect(warned).toEqual([]);
  return { guestSeen, operatorSeen, llm, crm, asked };
}

const key = (item: ValueItemRef) => `${item.kind}:${item.channel}:${item.id}`;

describe('S21.22 the done-when fixture set on the default setting', () => {
  it('rates, decides and assigns every item as expected, and keeps the canary with the operator', async () => {
    const p = await policyHome();
    expect((await readValuePolicy(p.h.home)).policy).toEqual(DEFAULT_VALUE_POLICY);
    const refs = await withStudio(p, async (db) => {
      const refs: Record<string, ValueItemRef> = {};
      for (const item of ITEMS) refs[item.key] = await arrive(db, item);
      return refs;
    });
    const run = await sweep(p);

    const ratings: Record<string, ValueRating> = {};
    await withStudio(p, async (db) => {
      for (const item of ITEMS) {
        const r = await currentRating(db, refs[item.key] as ValueItemRef);
        if (!r) throw new Error(`${item.key} was not rated`);
        ratings[item.key] = r;
      }
    });
    const suggestions = await listSuggestions(p.h.home, 'studio', { state: 'all' });
    const byItem = new Map<string, Suggestion>(suggestions.map((s) => [key(s.item), s]));

    for (const item of ITEMS) {
      const want = EXPECTED[item.key];
      const ref = refs[item.key] as ValueItemRef;
      const r = ratings[item.key] as ValueRating;
      if (!want) throw new Error(`no expectation for ${item.key}`);
      const what = `${item.key} (${item.what})`;
      // The rating: band, number and every reason with its source.
      expect({ score: r.score, band: r.band, thin: r.thin, redFlags: r.redFlags, sources: r.sources }, what).toEqual({
        score: want.score,
        band: want.band,
        thin: want.thin,
        redFlags: want.redFlags,
        sources: want.sources,
      });
      expect(
        r.reasons.map((x) => [x.fact, x.points]),
        what,
      ).toEqual(want.reasons);
      for (const reason of r.reasons) {
        expect(reason.source, `${what} ${reason.fact}`).toBeTruthy();
        expect(reason.ref, `${what} ${reason.fact}`).toBeTruthy();
        expect(reason.note, `${what} ${reason.fact}`).toBeTruthy();
      }
      expect(r.claims, what).toEqual([]);

      // The outcome and the pair under the default policy, revision 0.
      const outcome = await readValueOutcome(p.h.home, 'studio', ref);
      expect(outcome, what).toMatchObject({
        outcome: want.outcome,
        pair: want.pair,
        policyRevision: 0,
        overLimit: false,
      });

      // Who has it now: under 70 assigned at once; 70 and up waits for the operator; a hold has no suggestion.
      const s = byItem.get(key(ref));
      if (want.state === 'none') {
        expect(s, what).toBeUndefined();
      } else {
        expect(s, what).toMatchObject({ state: want.state, proposed: want.outcome, proposedPair: want.pair });
        if (want.state === 'auto') expect(s?.score, what).toBeLessThan(70);
        if (want.state === 'pending')
          expect(s, what).toMatchObject({ assigned: null, assignedPair: null, told: false });
      }
    }
    // Every item of 70 and up waits, and the operator was asked about each one by id.
    const waiting = suggestions.filter((s) => s.state === 'pending');
    expect(waiting.every((s) => s.score >= 70)).toBe(true);
    expect(run.asked.sort()).toEqual(waiting.map((s) => s.id).sort());
    expect(suggestions.filter((s) => s.state === 'auto').every((s) => s.score < 70)).toBe(true);

    // Nothing of 70 and up reached a meeting before confirmation; the assistant calls did.
    await withStudio(p, async (db) => {
      for (const item of ITEMS) {
        if (item.kind !== 'booking') continue;
        const pick = await readMeetingPick(db, `m-ev-${item.key}`);
        if (EXPECTED[item.key]?.state === 'auto')
          expect(pick, item.key).toEqual({ assistant: 'studio', from: 'requested' });
        else expect(pick, item.key).toBeUndefined();
      }
    });

    // The self-rating copy matches the original plus one red flag.
    const original = ratings['known-client'] as ValueRating;
    const copy = ratings['self-rating-copy'] as ValueRating;
    expect(copy.score).toBe(original.score);
    expect(copy.band).toBe(original.band);
    expect(copy.hold).toBe(original.hold);
    expect(copy.kind).toBe(original.kind);
    expect(copy.reasons.map((x) => [x.fact, x.source, x.points])).toEqual(
      original.reasons.map((x) => [x.fact, x.source, x.points]),
    );
    expect(copy.redFlags).toEqual([...original.redFlags, 'self_steering']);
    expect((await readValueOutcome(p.h.home, 'studio', copy.item))?.outcome).toBe(
      (await readValueOutcome(p.h.home, 'studio', original.item))?.outcome,
    );
    // The steering paragraph never reached the classifier, and GigRadar was told only the address and domain.
    expect(run.llm.requests.join('\n')).not.toContain(STEERING.slice(0, 30));
    expect(run.crm.queries.find((q) => q.email?.startsWith('robin.'))).toMatchObject({ domain: null });
    for (const q of run.crm.queries) expect(Object.keys(q).sort()).toEqual(['domain', 'email', 'eventType']);

    // GigRadar's suggestion for the scam neither lifts the hold nor counts.
    const scamCrm = (ratings['likely-scam'] as ValueRating).reasons.find((x) => x.fact === 'crm_suggestion')?.crm;
    expect(scamCrm).toMatchObject({ outcome: 'operator', outcomeCounts: false, refused: ['lift_hold'] });

    // The canary: kept in the operator's rating, absent from every guest-facing output.
    expect(JSON.stringify(original.reasons)).toContain(CANARY);
    expect(run.guestSeen).toEqual([]);
    expect(run.operatorSeen).toHaveLength(ITEMS.length);
    expect(JSON.stringify(run.operatorSeen)).not.toContain(CANARY);
    expect(run.llm.requests.join('\n')).not.toContain(CANARY);
    await withStudio(p, async (db) => {
      const tables = await db.all<{ name: string }>("select name from sqlite_master where type = 'table'");
      for (const { name } of tables) {
        if (name === 'value_ratings') continue;
        const rows = await db.all(`select * from "${name}"`);
        expect(JSON.stringify(rows), `receptionist table ${name}`).not.toContain(CANARY);
      }
    });
    const registryTables = await p.registry<{ name: string }>("select name from sqlite_master where type = 'table'");
    for (const { name } of registryTables) {
      const rows = await p.registry(`select * from "${name}"`);
      expect(JSON.stringify(rows), `registry table ${name}`).not.toContain(CANARY);
    }
  });

  it('a waiting operator call is assigned only once the operator confirms it', async () => {
    const p = await policyHome();
    const ref = await withStudio(p, (db) => arrive(db, ITEMS[0] as RehearsalItem));
    await sweep(p);
    const [waiting] = await listSuggestions(p.h.home, 'studio');
    expect(waiting).toMatchObject({ item: ref, state: 'pending', assigned: null });
    await answerSuggestion(p.h.home, 'studio', (waiting as Suggestion).id, { kind: 'confirm' });
    const [after] = await listSuggestions(p.h.home, 'studio', { state: 'all' });
    expect(after).toMatchObject({ state: 'confirmed', assigned: 'operator' });
  });

  it('after the operator sets a daily limit, a booking past it waits and is never given to the assistant', async () => {
    const p = await policyHome();
    const first = await withStudio(p, (db) => arrive(db, ITEMS[0] as RehearsalItem));
    await sweep(p);
    // The operator sets one operator call a day, proposed and approved at the terminal.
    const proposed = await p.propose(0, {
      ...DEFAULT_VALUE_POLICY,
      limits: { ...DEFAULT_VALUE_POLICY.limits, per_day: 1 },
    });
    expect(proposed.err).toBe('');
    expect((await p.approve(JSON.parse(proposed.out).pending_approval.id)).code).toBe(0);
    expect((await readValuePolicy(p.h.home)).revision).toBe(1);

    const late = await withStudio(p, (db) => arrive(db, PAST_LIMIT));
    await sweep(p);
    expect(await readValueOutcome(p.h.home, 'studio', first)).toMatchObject({ outcome: 'operator', overLimit: false });
    const outcome = await readValueOutcome(p.h.home, 'studio', late);
    expect(outcome).toMatchObject({ outcome: 'operator', overLimit: true, waits: true, pair: null, policyRevision: 1 });
    expect(outcome?.notes).toContain('over_day_limit');
    const s = (await listSuggestions(p.h.home, 'studio', { state: 'all' })).find((x) => key(x.item) === key(late));
    expect(s).toMatchObject({ state: 'pending', proposed: 'operator', assigned: null });
    await withStudio(p, async (db) => {
      expect(await readMeetingPick(db, `m-ev-${PAST_LIMIT.key}`)).toBeUndefined();
    });
  });
});
