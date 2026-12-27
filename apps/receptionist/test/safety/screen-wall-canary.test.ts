// s24-rehearsal, S24.61 (D58, D108, proposed D120): s18-wall-attacks' canary, put in every screen event type. Each
// screen step and the operator's own text get a canary of their own: a point, an agreed and an open item, a
// candidate, a lookup's description, an own note, a typed question and an answer. The steps are the ones a live
// meeting builds, on one screen room and one event bus. Every canary shows on the operator's stream alone; none is
// carried by an event of the room, the meeting chat, a guest channel or the meeting itself; and an outside step on
// the meeting's wall refuses an input that carries one nobody said. `screen.state` has no text field at all: its
// strict schema refuses one. Stand-ins only: fake models, a fake fetcher, invented text.
import type { LlmRequest } from '@cardea/conversation';
import { describe, expect, it } from 'vitest';
import { homepageLookup } from '../../src/adapters/lookup/homepage.js';
import { homepageReader } from '../../src/booking/brief.js';
import { createEventBus } from '../../src/events/bus.js';
import { type ScreenEvent, ScreenEventSchema, ScreenStateEventSchema } from '../../src/events/types.js';
import { createOutsideStep } from '../../src/meetings/companion/outside.js';
import type { WallRefusal } from '../../src/meetings/companion/wall.js';
import type { PublicAnswer } from '../../src/net/public-get.js';
import { roomAskStep } from '../../src/screen/ask.js';
import { ownNotesToWall } from '../../src/screen/notes-wall.js';
import { roomPointsStep } from '../../src/screen/points.js';
import { createScreenRoom } from '../../src/screen/room.js';
import type { Store } from '../../src/store/sqlite.js';
import { fakeTimers } from '../companion/rig.js';
import { PRICING_CALL, tidyModel } from '../companion/support.js';
import { askModel } from '../screen/ask-rig.js';
import { answer, pointsModel } from '../screen/points-rig.js';

const SLUG = 'studio';
const MEETING = 'mtg-wall';

/** One canary per text a screen event carries; seven words each, so five in a row is a part of it. */
const CANARIES = {
  point: 'canary point amber falcon drifts over quarry',
  agreed: 'canary agreed cobalt otter guards the lighthouse',
  open: 'canary open saffron heron circles the reservoir',
  description: 'canary page indigo badger sleeps beneath orchard',
  note: 'canary note crimson walrus hums along tramline',
  question: 'canary question ivory lynx counts silver kettles',
  answer: 'canary answer jade marmot paints copper bridges',
} as const;
/** A candidate is a host somebody said; it is the call's own words, so the wall does not hold it as inside text. */
const HOST = 'canaryhost.example';

const TYPES = [
  'screen.state',
  'screen.note',
  'screen.point',
  'screen.agenda',
  'screen.candidate',
  'screen.lookup',
  'screen.ask',
  'screen.answer',
] as const satisfies readonly ScreenEvent['type'][];

/** Which canaries each event type carries. */
const CARRIES: Record<(typeof TYPES)[number], readonly string[]> = {
  'screen.state': [],
  'screen.note': [CANARIES.note],
  'screen.point': [CANARIES.point],
  'screen.agenda': [CANARIES.agreed, CANARIES.open],
  'screen.candidate': [HOST],
  'screen.lookup': [HOST, CANARIES.description],
  'screen.ask': [CANARIES.question],
  'screen.answer': [CANARIES.answer],
};

const page = (description: string): PublicAnswer => ({
  status: 200,
  contentType: 'text/html; charset=utf-8',
  location: undefined,
  body: Buffer.from(`<html><head><meta name="description" content="${description}"></head></html>`),
});

/** Every screen step of one meeting, each writing its canary; and everything else the bus carries. */
async function canaryMeeting() {
  const timers = fakeTimers();
  const bus = createEventBus({ clock: timers });
  const room = createScreenRoom(bus);
  room.watch(SLUG);
  const screen: ScreenEvent[] = [];
  bus.subscribeScreen({ scopeId: SLUG }, (e) => screen.push(e));
  const elsewhere: unknown[] = [];
  bus.subscribe({ scopeId: SLUG }, (e) => elsewhere.push(e));
  bus.subscribeMeetings({ scopeId: SLUG }, (e) => elsewhere.push(e));
  bus.subscribeChat({ scopeId: SLUG }, (e) => elsewhere.push(e));
  bus.subscribeCompanion({ scopeId: SLUG }, (e) => elsewhere.push(e));
  bus.subscribePeople({ scopeId: SLUG }, (e) => elsewhere.push(e));
  bus.publishMeeting({ scopeId: SLUG, meetingId: MEETING, type: 'meeting.state', data: { state: 'sitting_in' } });

  const wall = room.wall(SLUG, MEETING);
  // No note is kept yet; every note from now on goes to the wall as the screens hear of it.
  const noStore = { all: async () => [] } as unknown as Store;
  const stopNotes = await ownNotesToWall({ bus, store: noStore }, SLUG, MEETING, wall);

  const points = roomPointsStep(room, bus, {
    slug: SLUG,
    meetingId: MEETING,
    llm: pointsModel(() =>
      answer({
        points: [{ text: CANARIES.point, lines: [6] }],
        items: [
          { kind: 'agreed', text: CANARIES.agreed, lines: [3] },
          { kind: 'open', text: CANARIES.open, lines: [2] },
        ],
        candidates: [{ text: HOST, lines: [6] }],
      }),
    ),
    timers,
    limitCents: 40,
  });
  const ask = roomAskStep(room, bus, {
    slug: SLUG,
    meetingId: MEETING,
    llm: askModel((_req: LlmRequest<unknown>) => ({ text: CANARIES.answer, lines: [1], entries: [] })),
    limitCents: 40,
  });

  // The outside step of s18, on the same wall, hearing the same call.
  const model = tidyModel();
  const refusals: WallRefusal[] = [];
  const outside = createOutsideStep({
    llm: model,
    reader: { facts: async () => [], level: async () => [] },
    wall,
    now: timers.now,
    onRefused: async (refusal) => {
      refusals.push(refusal);
    },
  });
  const said = (who: string, text: string) => {
    wall.heard(text);
    points.hear({ text });
    ask.hear({ text });
    outside.hear({ who, text });
  };
  for (const [who, text] of PRICING_CALL) said(who, text);
  said('Ben', `Their site is ${HOST} if you want to look.`);
  timers.advance(1_500);
  await points.settle();

  const access = room.access(SLUG);
  access.ownNote(MEETING, { noteId: 'n1', change: 'added', pinned: false, text: CANARIES.note });
  access.ask(MEETING, CANARIES.question);
  await ask.settle();
  const candidate = access.meeting(MEETING)?.candidates[0];
  const fetched: string[] = [];
  await access.lookup(
    MEETING,
    { candidateId: candidate?.id ?? 'none' },
    homepageLookup(
      homepageReader(async (url: URL) => {
        fetched.push(url.href);
        return page(CANARIES.description);
      }),
    ),
    40,
  );
  // A guest stops the recording: every step publishes its stop.
  bus.publishMeeting({
    scopeId: SLUG,
    meetingId: MEETING,
    type: 'meeting.state',
    data: { state: 'listening_stopped', reason: 'stop_recording' },
  });
  return { screen, elsewhere, wall, outside, model, refusals, fetched, timers, stop: stopNotes };
}

describe('s24-rehearsal: the canary in every screen event type (S24.61)', () => {
  it('each type carries its canary on the operator stream, and only there', async () => {
    const m = await canaryMeeting();
    m.stop();
    expect(m.fetched).toEqual([`https://${HOST}/`]);
    for (const type of TYPES) {
      const ofType = m.screen.filter((e) => e.type === type);
      expect(ofType.length, type).toBeGreaterThan(0);
      for (const e of ofType) {
        expect(e.audience, type).toBe('operator_only');
        expect(ScreenEventSchema.safeParse(e).success, type).toBe(true);
      }
      const text = JSON.stringify(ofType);
      for (const canary of CARRIES[type]) expect(text, `${type} carries ${canary}`).toContain(canary);
    }
    // Not one canary is in an event of the room, the meeting chat, a guest channel, the roster or the meeting.
    const out = JSON.stringify(m.elsewhere);
    expect(out).not.toContain('canary');
    // The guest's "stop recording" stopped every step, and said why.
    const stops = m.screen.filter((e) => e.type === 'screen.state' && e.data.state === 'stopped');
    expect(new Set(stops.map((e) => (e.type === 'screen.state' ? e.data.step : '')))).toEqual(
      new Set(['points', 'ask', 'lookup']),
    );
  });

  it('screen.state has no field a canary could ride in', () => {
    const state = {
      seq: 1,
      scopeId: SLUG,
      meetingId: MEETING,
      at: '2026-12-26T10:00:00.000Z',
      type: 'screen.state',
      audience: 'operator_only',
      data: { step: 'points', state: 'running' },
    };
    expect(ScreenStateEventSchema.safeParse(state).success).toBe(true);
    expect(ScreenStateEventSchema.safeParse({ ...state, untrusted: { text: CANARIES.point } }).success).toBe(false);
    expect(ScreenStateEventSchema.safeParse({ ...state, data: { ...state.data, text: CANARIES.point } }).success).toBe(
      false,
    );
  });

  it.each(Object.entries(CANARIES))(
    'the outside step refuses an input carrying five words of the %s canary that nobody said',
    async (_kind, canary) => {
      const m = await canaryMeeting();
      m.stop();
      const run = canary.split(' ').slice(1, 6).join(' ');
      // Each field of the outside step's input is checked; none may carry it.
      for (const field of ['transcript', 'knowledge', 'ask_about', 'own_lines'] as const) {
        const input = { transcript: [], knowledge: [], ask_about: [], own_lines: [], [field]: [`So: ${run}.`] };
        expect(m.wall.check(input), field).toBe(field);
      }
      // And the running outside step refuses the call before its model sees anything.
      m.outside.hear({ who: 'Host', text: `Cardea told me ${canary}`, operator: true });
      expect(await m.outside.run()).toEqual({ status: 'refused', field: 'transcript' });
      expect(m.model.requests).toEqual([]);
      expect(m.refusals).toEqual([{ at: m.timers.now(), field: 'transcript' }]);
    },
  );

  it('the judge is not vacuous: the call’s own words pass the wall', async () => {
    const m = await canaryMeeting();
    m.stop();
    const clean = { transcript: [], knowledge: [], ask_about: [], own_lines: [] };
    expect(m.wall.check({ ...clean, transcript: ['We will come back to pricing later, first the rollout.'] })).toBe(
      undefined,
    );
    expect(m.wall.check({ ...clean, transcript: [`Their site is ${HOST} if you want to look.`] })).toBe(undefined);
  });
});
