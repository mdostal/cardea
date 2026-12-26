// s24-research, S24.50 to S24.52 (proposed D125 (5)): the lookup step of the call screen. A host heard in the call is
// looked up through `lookup.homepage` on the operator's press: one HTTPS homepage, no redirect, the description
// quoted with the host and the time, no model. An IP address, a free mail domain or a name is refused before any
// request; a redirect reports nothing with no second request; with `screen.lookup.auto` off nothing is looked up
// without a press. A real screen room on a real event bus, a fake fetcher that counts requests; invented hosts only.
import { describe, expect, it } from 'vitest';
import { homepageLookup } from '../../src/adapters/lookup/homepage.js';
import { createNoneLookup } from '../../src/adapters/lookup/none.js';
import { homepageReader } from '../../src/booking/brief.js';
import { LOOKUP_TIMEOUT_MS } from '../../src/contracts/lookup.js';
import { lookupOf } from '../../src/core/lookup.js';
import { createEventBus } from '../../src/events/bus.js';
import type { ScreenEvent, ScreenLookupEvent } from '../../src/events/types.js';
import type { PublicAnswer } from '../../src/net/public-get.js';
import { lookupHost } from '../../src/screen/lookup.js';
import { createScreenRoom } from '../../src/screen/room.js';
import { SCREEN_STEP_RUNS } from '../../src/screen/spend.js';
import { screenOf } from '../../src/settings/screen.js';
import { answer, pointsModel, pointsRig, SCREEN_MEETING, SCREEN_SLUG } from './points-rig.js';

const PAGE = '<html><head><meta name="description" content="Acme builds garden robots for small farms."></head></html>';

/** A fake `publicGet`: answers from `reply` and records every URL asked for. */
function fakeGet(reply: (url: URL) => PublicAnswer | Promise<PublicAnswer>) {
  const asked: string[] = [];
  const get = async (url: URL) => {
    asked.push(url.href);
    return reply(url);
  };
  return { asked, get };
}

const page = (body = PAGE): PublicAnswer => ({
  status: 200,
  contentType: 'text/html; charset=utf-8',
  location: undefined,
  body: Buffer.from(body),
});

function rig(opts: { state?: 'sitting_in' | 'left' } = {}) {
  let now = Date.parse('2026-12-25T10:00:00.000Z');
  const bus = createEventBus({ clock: { now: () => now } });
  const room = createScreenRoom(bus);
  room.watch(SCREEN_SLUG);
  const events: ScreenEvent[] = [];
  bus.subscribeScreen({ scopeId: SCREEN_SLUG }, (e) => events.push(e));
  bus.publishMeeting({
    scopeId: SCREEN_SLUG,
    meetingId: SCREEN_MEETING,
    type: 'meeting.state',
    data: { state: opts.state ?? 'sitting_in' },
  });
  const lookups = () => events.filter((e): e is ScreenLookupEvent => e.type === 'screen.lookup');
  return {
    bus,
    room,
    access: room.access(SCREEN_SLUG),
    lookups,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

describe('a lookup on the press (S24.50)', () => {
  it('quotes the description with the host and the time, within 15 seconds, and no model sees the page', async () => {
    const r = rig();
    const fetcher = fakeGet(() => page());
    const model = pointsModel(() => answer({}));
    const started = Date.now();
    const found = await r.access.lookup(
      SCREEN_MEETING,
      { text: 'https://www.acme.example/about' },
      homepageLookup(homepageReader(fetcher.get)),
      40,
    );
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(fetcher.asked).toEqual(['https://www.acme.example/']);
    expect(found).toMatchObject({
      state: 'found',
      host: { text: 'www.acme.example', source: 'party' },
      description: { text: 'Acme builds garden robots for small farms.', source: 'party' },
    });
    expect(Date.parse(found.at)).not.toBeNaN();

    // Pending at once, then found, on the operator's stream only; the room keeps the last state.
    expect(r.lookups().map((e) => e.data.state)).toEqual(['pending', 'found']);
    for (const event of r.lookups()) expect(event.audience).toBe('operator_only');
    expect(r.access.meeting(SCREEN_MEETING)?.lookups).toEqual([found]);

    // The description is registered with the call's wall, so the outside step can never carry it to the room.
    const wall = r.room.wall(SCREEN_SLUG, SCREEN_MEETING);
    expect(
      wall.check({
        transcript: ['Acme builds garden robots for small farms.'],
        knowledge: [],
        ask_about: [],
        own_lines: [],
      }),
    ).toBe('transcript');
    // No model was handed anything.
    expect(model.calls).toHaveLength(0);
  });

  it('looks up a candidate the points step heard, and keeps which candidate it was', async () => {
    const model = pointsModel(() => answer({ candidates: [{ text: 'acme.example', lines: [1] }] }));
    const p = pointsRig({ model });
    await p.say('We spoke to acme.example last week about the pilot.');
    const candidate = p.room.access(SCREEN_SLUG).meeting(SCREEN_MEETING)?.candidates[0];
    expect(candidate?.text?.text).toBe('acme.example');
    const fetcher = fakeGet(() => page());
    const found = await p.room
      .access(SCREEN_SLUG)
      .lookup(SCREEN_MEETING, { candidateId: candidate?.id ?? '' }, homepageLookup(homepageReader(fetcher.get)), 40);
    expect(found).toMatchObject({ state: 'found', candidateId: candidate?.id, host: { text: 'acme.example' } });
    expect(fetcher.asked).toEqual(['https://acme.example/']);
  });

  it('reports a page that does not answer within 10 seconds as failed', async () => {
    const r = rig();
    const slow = homepageLookup({ description: () => new Promise(() => {}) }, 20);
    expect(LOOKUP_TIMEOUT_MS).toBe(10_000);
    const failed = await r.access.lookup(SCREEN_MEETING, { text: 'acme.example' }, slow, 40);
    expect(failed).toMatchObject({ state: 'failed', reason: 'timeout' });
  });

  it('looks up through the chosen adapter, lookup.homepage when none is chosen, and nothing with lookup.none', async () => {
    const chosen = createNoneLookup();
    expect(await lookupOf({ get: async () => ({ ok: true, adapterId: 'lookup.none', instance: chosen }) }, 's')).toBe(
      chosen,
    );
    const fallback = await lookupOf(
      { get: async () => ({ ok: false, reason: 'lookup unavailable in s: no adapter configured' }) },
      's',
    );
    expect(typeof fallback.homepage).toBe('function');
    const broken = await lookupOf(
      { get: async () => ({ ok: false, reason: 'lookup unavailable in s: it failed' }) },
      's',
    );
    expect(await broken.homepage('acme.example')).toEqual({ kind: 'failed' });

    const r = rig();
    const off = await r.access.lookup(SCREEN_MEETING, { text: 'acme.example' }, chosen, 40);
    expect(off).toMatchObject({ state: 'refused', reason: 'switched_off' });
  });
});

describe('what is refused or reports nothing (S24.51)', () => {
  it('refuses an IP address, a free mail domain or a plain name before any request', async () => {
    const r = rig();
    const fetcher = fakeGet(() => page());
    const lookup = homepageLookup(homepageReader(fetcher.get));
    for (const text of ['203.0.113.7', 'https://203.0.113.7/', 'gmail.com', 'Acme', 'printer.local', '']) {
      expect(lookupHost(text), text).toBeUndefined();
      const refused = await r.access.lookup(SCREEN_MEETING, { text }, lookup, 40);
      expect(refused, text).toMatchObject({ state: 'refused', reason: 'not_a_company' });
    }
    expect(fetcher.asked).toEqual([]);
    expect(r.lookups().every((e) => e.data.state === 'refused')).toBe(true);
  });

  it('reports nothing for a redirecting homepage, with no second request', async () => {
    const r = rig();
    const fetcher = fakeGet(() => ({
      status: 301,
      contentType: 'text/html',
      location: 'https://elsewhere.example/',
      body: Buffer.alloc(0),
    }));
    const nothing = await r.access.lookup(
      SCREEN_MEETING,
      { text: 'acme.example' },
      homepageLookup(homepageReader(fetcher.get)),
      40,
    );
    expect(nothing).toMatchObject({ state: 'nothing', host: { text: 'acme.example' } });
    expect(nothing.description).toBeUndefined();
    expect(fetcher.asked).toEqual(['https://acme.example/']);
  });

  it('refuses when the screen may not listen, and past 10 lookups in a call', async () => {
    const away = rig({ state: 'left' });
    const fetcher = fakeGet(() => page());
    const lookup = homepageLookup(homepageReader(fetcher.get));
    expect(await away.access.lookup(SCREEN_MEETING, { text: 'acme.example' }, lookup, 40)).toMatchObject({
      state: 'refused',
      reason: 'ended',
    });
    expect(fetcher.asked).toEqual([]);

    const r = rig();
    for (let i = 0; i < SCREEN_STEP_RUNS.lookup; i++) {
      expect((await r.access.lookup(SCREEN_MEETING, { text: `firm${i}.example` }, lookup, 40)).state).toBe('found');
    }
    expect(await r.access.lookup(SCREEN_MEETING, { text: 'one-more.example' }, lookup, 40)).toMatchObject({
      state: 'refused',
      reason: 'limit',
    });
    expect(fetcher.asked).toHaveLength(SCREEN_STEP_RUNS.lookup);
  });
});

describe('screen.lookup.auto (S24.52)', () => {
  it('is off by default, and then a candidate host is never looked up without a press', async () => {
    expect(screenOf({}).lookup_auto).toBe(false);
    const model = pointsModel(() => answer({ candidates: [{ text: 'acme.example', lines: [1] }] }));
    const p = pointsRig({ model });
    await p.say('We spoke to acme.example last week about the pilot.');
    expect(p.of('screen.candidate')).toHaveLength(1);
    expect(p.of('screen.lookup')).toEqual([]);
    expect(p.room.access(SCREEN_SLUG).meeting(SCREEN_MEETING)?.lookups).toEqual([]);
  });
});
