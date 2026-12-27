// s21-suggest-confirm (PANT-3404, D117): every value outcome becomes a suggestion; under the default setting
// an assistant item is assigned at once and an operator call waits for the operator to confirm, change or
// drop it. Invented slugs, bookings and meetings only; no network.
//
//   S21.10  with the default setting, items under 70 go to the assistant at once and 70 and up wait
//   S21.11  given a confirmed suggestion, the meeting's role and assistant are those of the suggestion
//   S21.12  given a suggestion nobody answered, the call runs on its earlier path when it starts
//   S21.13  a push for a suggestion has a body holding only the kind and an id
import { afterEach, describe, expect, it } from 'vitest';
import { generateVapidKeys } from '../../src/adapters/push/webpush.js';
import { readMeetingPick } from '../../src/assistants/meeting.js';
import { openBookingStore } from '../../src/booking/store.js';
import { createEventBus } from '../../src/events/bus.js';
import type { HomePath } from '../../src/home/resolve.js';
import { setUiSessionPush } from '../../src/home/token.js';
import { type PushService, startPushService } from '../../src/push/service.js';
import { openReceptionistFile } from '../../src/store/receptionist-store.js';
import type { Store } from '../../src/store/sqlite.js';
import { decideOutcomes } from '../../src/value/outcomes.js';
import { DEFAULT_VALUE_POLICY } from '../../src/value/policy.js';
import { applyValuePolicy, decideValueOutcome } from '../../src/value/policy-store.js';
import { saveRating } from '../../src/value/store.js';
import {
  answerSuggestion,
  applyBookingAssignment,
  assignmentForBooking,
  listSuggestions,
  type Suggestion,
  suggestFor,
  suggestionCounts,
} from '../../src/value/suggest.js';
import type { ValueRating } from '../../src/value/types.js';
import { signIn, uiServer } from '../control/ui/support.js';
import { slug } from '../store/fixtures.js';
import { createFakePushService } from '../support/fake-push.js';
import { policyHome, rated, WED } from './policy-support.js';

const SLOT = new Date(WED).toISOString();
const clock = () => WED;

async function withStudio<T>(home: HomePath, run: (db: Store) => Promise<T>): Promise<T> {
  const file = await openReceptionistFile(home, slug('studio'));
  try {
    return await run(file.store);
  } finally {
    await file.close();
  }
}

/** A booked request with its calendar event `uid`; with `meeting`, the meeting that came from it too. */
async function booked(db: Store, uid: string, meeting = true): Promise<string> {
  const store = await openBookingStore(db);
  const booking = await store.create({
    eventTypeId: '101',
    slotStart: SLOT,
    state: 'booked',
    providerBookingId: uid,
    attendeeName: 'Example Guest',
    attendeeEmail: 'guest@example.com',
    attendeeTimeZone: 'UTC',
    note: '',
  });
  if (meeting) await addMeeting(db, uid);
  return booking.id;
}

async function addMeeting(db: Store, uid: string): Promise<void> {
  await db.run(
    `insert into meetings (id, event_uid, original_start, starts_at, ends_at, state, platform, way_in, origin, sequence, title, created_at, updated_at)
       values (?, ?, 'a', 'a', 'b', 'scheduled', 'unknown', 'none', 'invitation', 0, 'Example catch-up', 'a', 'a')`,
    [`m-${uid}`, uid],
  );
}

/** Saves a rating of `score` for one booking in the receptionist's file, as the rater would. */
async function rateBooking(db: Store, bookingId: string, score: number, version = 1): Promise<void> {
  const rating: Omit<ValueRating, 'version'> = {
    item: { kind: 'booking', channel: '', id: bookingId },
    score,
    band: score >= 70 ? 'operator' : 'assistant',
    thin: false,
    hold: null,
    kind: 'buy',
    reasons: [],
    claims: [],
    redFlags: [],
    sources: ['request'],
    ratedAt: SLOT,
  };
  await saveRating(db, rating, `fp-${bookingId}-${version}`, `rq-${bookingId}`);
}

/** Decides the studio's ratings like the value loop does, collecting each suggestion that asks. */
async function decide(home: HomePath, db: Store): Promise<Suggestion[]> {
  const asked: Suggestion[] = [];
  await decideOutcomes(home, 'studio', db, clock, { ask: (s) => asked.push(s) });
  return asked;
}

const everyAssignmentWaits = (home: HomePath) =>
  applyValuePolicy(home, {
    baseRevision: 0,
    policy: { ...DEFAULT_VALUE_POLICY, confirm: 'every' },
    approvalId: 'apr_test_every',
  });

describe('S21.10 the default setting', () => {
  it('assigns items under 70 to the assistant at once, and items of 70 and up wait for the operator', async () => {
    const p = await policyHome();
    const { low, high, asked } = await withStudio(p.h.home, async (db) => {
      const low = await booked(db, 'ev-low');
      const high = await booked(db, 'ev-high');
      await rateBooking(db, low, 40);
      await rateBooking(db, high, 85);
      return { low, high, asked: await decide(p.h.home, db) };
    });

    // Only the operator call goes to the operator.
    expect(asked.map((s) => [s.item.id, s.proposed, s.state])).toEqual([[high, 'operator', 'pending']]);
    const all = await listSuggestions(p.h.home, 'studio', { state: 'all' });
    expect(all.find((s) => s.item.id === low)).toMatchObject({
      state: 'auto',
      proposed: 'assistant',
      assigned: 'assistant',
      assignedPair: { role: 'studio', assistant: 'studio' },
    });
    expect(await assignmentForBooking(p.h.home, 'studio', low)).toMatchObject({ outcome: 'assistant', state: 'auto' });
    expect(await assignmentForBooking(p.h.home, 'studio', high)).toBeNull();
    await withStudio(p.h.home, async (db) => {
      expect(await readMeetingPick(db, 'm-ev-low')).toEqual({ assistant: 'studio', from: 'requested' });
      expect(await readMeetingPick(db, 'm-ev-high')).toBeUndefined();
      // Deciding again adds nothing: each outcome has its suggestion.
      expect(await decide(p.h.home, db)).toEqual([]);
    });
    expect(await listSuggestions(p.h.home, 'studio', { state: 'all' })).toHaveLength(2);
  });

  it('"every assignment waits for me" keeps the assistant items for the operator too', async () => {
    const p = await policyHome();
    await everyAssignmentWaits(p.h.home);
    const asked = await withStudio(p.h.home, async (db) => {
      await rateBooking(db, await booked(db, 'ev-low'), 40);
      const asked = await decide(p.h.home, db);
      expect(await readMeetingPick(db, 'm-ev-low')).toBeUndefined();
      return asked;
    });
    expect(asked.map((s) => [s.proposed, s.state])).toEqual([['assistant', 'pending']]);
  });

  it('a re-rating that changes a confirmed assignment is a new suggestion, never applied silently', async () => {
    const p = await policyHome();
    await everyAssignmentWaits(p.h.home);
    const item = { kind: 'booking' as const, channel: '', id: 'bk-rerated' };
    const at = { source: 'booking' as const, eventType: 'intro-30', at: WED };
    const first = await decideValueOutcome(p.h.home, 'studio', rated(40, { item }), at);
    const asked = await suggestFor(p.h.home, first.outcome, 'buy', clock);
    if (asked.suggestion === null) throw new Error('no suggestion');
    await answerSuggestion(p.h.home, 'studio', asked.suggestion.id, { kind: 'confirm' }, clock);

    const again = await decideValueOutcome(p.h.home, 'studio', rated(88, { item, version: 2 }), at);
    const next = await suggestFor(p.h.home, again.outcome, 'buy', clock);
    expect(next).toMatchObject({ ask: true, suggestion: { proposed: 'operator', state: 'pending' } });
    // The confirmed assignment stays in force until the new one is answered.
    expect(await assignmentForBooking(p.h.home, 'studio', item.id)).toMatchObject({
      outcome: 'assistant',
      state: 'confirmed',
    });

    // The same holds under the default setting for an item a person answered.
    await applyValuePolicy(p.h.home, { baseRevision: 1, policy: DEFAULT_VALUE_POLICY, approvalId: 'apr_test_back' });
    const third = await decideValueOutcome(p.h.home, 'studio', rated(30, { item, version: 3 }), at);
    expect(await suggestFor(p.h.home, third.outcome, 'buy', clock)).toMatchObject({ suggestion: null, ask: false });
    expect(await listSuggestions(p.h.home, 'studio', { state: 'pending' })).toEqual([]);
    expect(await assignmentForBooking(p.h.home, 'studio', item.id)).toMatchObject({ state: 'confirmed' });
  });
});

describe('S21.11 a confirmed suggestion', () => {
  it('gives the meeting the role and assistant of the suggestion, also for a change', async () => {
    const p = await policyHome();
    await p.ok(['assistants', 'set', 'ada', '--name', 'Ada']);
    await p.ok(['assistants', 'set', 'bo', '--name', 'Bo']);
    await p.ok(['roles', 'assign', 'studio', '--audience', 'outside', '--default', 'ada', '--allow', 'bo']);
    await everyAssignmentWaits(p.h.home);
    const [kept, changed, later] = await withStudio(p.h.home, async (db) => {
      const ids = [await booked(db, 'ev-kept'), await booked(db, 'ev-changed'), await booked(db, 'ev-later', false)];
      for (const id of ids) await rateBooking(db, id, 40);
      await decide(p.h.home, db);
      return ids;
    });
    const pending = await listSuggestions(p.h.home, 'studio');
    const idOf = (booking: string | undefined) => pending.find((s) => s.item.id === booking)?.id ?? '';

    // The operations, as the CLI runs them, confirm and change, and the meetings follow.
    await p.ok(['value', 'confirm', 'studio', idOf(kept)]);
    await p.ok(['value', 'change', 'studio', idOf(changed), '--outcome', 'assistant', '--assistant', 'bo']);
    await p.ok(['value', 'confirm', 'studio', idOf(later)]);
    await withStudio(p.h.home, async (db) => {
      expect(await readMeetingPick(db, 'm-ev-kept')).toEqual({ assistant: 'ada', from: 'requested' });
      expect(await readMeetingPick(db, 'm-ev-changed')).toEqual({ assistant: 'bo', from: 'requested' });

      // A meeting that arrives after the answer gets the pair when it is stored (meetings-watch).
      await addMeeting(db, 'ev-later');
      await applyBookingAssignment(p.h.home, 'studio', db, 'ev-later');
      expect(await readMeetingPick(db, 'm-ev-later')).toEqual({ assistant: 'ada', from: 'requested' });
    });
    expect(await assignmentForBooking(p.h.home, 'studio', changed ?? '')).toMatchObject({
      outcome: 'assistant',
      pair: { role: 'studio', assistant: 'bo' },
      state: 'changed',
    });
    expect(await suggestionCounts(p.h.home, 'studio')).toEqual([{ kind: 'buy', confirmed: 2, changed: 1, dropped: 0 }]);
  });

  it('a change to an assistant the role does not allow, or a second answer, is refused', async () => {
    const p = await policyHome();
    await everyAssignmentWaits(p.h.home);
    const id = await withStudio(p.h.home, async (db) => {
      await rateBooking(db, await booked(db, 'ev-x'), 40);
      return (await decide(p.h.home, db))[0]?.id ?? '';
    });
    await expect(
      answerSuggestion(p.h.home, 'studio', id, { kind: 'change', outcome: 'assistant', assistant: 'nobody' }),
    ).rejects.toMatchObject({ name: 'SuggestionError' });
    await answerSuggestion(p.h.home, 'studio', id, { kind: 'drop' });
    await expect(answerSuggestion(p.h.home, 'studio', id, { kind: 'confirm' })).rejects.toMatchObject({
      code: 'answered',
    });
  });
});

describe('S21.12 a suggestion nobody answered', () => {
  it('leaves the call on its earlier path when it starts', async () => {
    const p = await policyHome();
    await everyAssignmentWaits(p.h.home);
    await withStudio(p.h.home, async (db) => {
      const operatorCall = await booked(db, 'ev-op', false);
      const assistantCall = await booked(db, 'ev-as', false);
      await rateBooking(db, operatorCall, 90);
      await rateBooking(db, assistantCall, 40);
      expect(await decide(p.h.home, db)).toHaveLength(2);

      // The meetings arrive and the calls start: nothing in force, so neither meeting names an assistant
      // and each runs as it would without a value policy.
      for (const uid of ['ev-op', 'ev-as']) {
        await addMeeting(db, uid);
        await applyBookingAssignment(p.h.home, 'studio', db, uid);
        expect(await readMeetingPick(db, `m-${uid}`)).toBeUndefined();
      }
      expect(await assignmentForBooking(p.h.home, 'studio', operatorCall)).toBeNull();
      expect(await assignmentForBooking(p.h.home, 'studio', assistantCall)).toBeNull();
    });
    expect(await listSuggestions(p.h.home, 'studio')).toHaveLength(2);
  });
});

let pushes: PushService | undefined;
afterEach(() => {
  pushes?.close();
  pushes = undefined;
});

describe('S21.13 the push for a suggestion', () => {
  it('has a body holding only the kind and an id', async () => {
    const p = await policyHome();
    const session = await signIn(uiServer(p.h.home), p.h.home);
    const fake = createFakePushService();
    expect(setUiSessionPush(p.h.home, session.id, fake.subscribe())).toBe(true);
    const vapid = generateVapidKeys();
    pushes = startPushService({
      home: p.h.home,
      bus: createEventBus({ clock: { now: () => Date.now() } }),
      vapid: async () => vapid,
      fetch: fake.fetch,
      warn: () => {},
    });
    const service = pushes;

    // Wired as the value loop wires it in main.ts.
    const asked = await withStudio(p.h.home, async (db) => {
      await rateBooking(db, await booked(db, 'ev-push'), 92);
      const asked: Suggestion[] = [];
      await decideOutcomes(p.h.home, 'studio', db, clock, {
        ask: (s) => {
          asked.push(s);
          void service.notifier.notify('approval', s.id, 'studio');
        },
      });
      return asked;
    });
    await service.notifier.settled();
    expect(asked).toHaveLength(1);
    expect(fake.sent).toHaveLength(1);
    const [sent] = fake.sent;
    if (sent === undefined) throw new Error('no push');
    const body = fake.decrypt(sent);
    expect(body).toEqual({ kind: 'approval', id: asked[0]?.id });
    expect(Object.keys(body as object).sort()).toEqual(['id', 'kind']);
    // The id is random hex and may hold any digits, so the leak check reads the body without it.
    expect(JSON.stringify({ ...(body as object), id: null })).not.toMatch(/ev-push|Example Guest|92|operator/);
  });
});
