// PANT-4311: one of the operator's receptionists in a meeting, never two, over the whole service: two that are invited to
// the same room, and one that was killed a moment ago in another container. Scripted joiners, invented names, no network.
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { roomKeys } from '../../src/meetings/rooms.js';
import { HOLDER_GONE_MS, RENEW_MS } from '../../src/meetings/ways-live.js';
import { readSettings, writeSettings } from '../../src/settings/service.js';
import { openStore } from '../../src/store/sqlite.js';
import { INSTANCE_DB } from '../../src/store/system-store.js';
import { CHAT } from '../channels/harness.js';
import { newProbe, textChannel } from '../channels/support.js';
import { LINK, LINK_JOINER, OTHER_SLUG, person, SPARE_JOINER } from '../operations/meetings-home.js';
import { calendarDouble, invite, type OwnCalendar } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';
import { kill } from './kill.js';
import { type CalendarHome, calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('only one of yours in a meeting (PANT-4311)', () => {
  it('the second receptionist stays out, and the operator is told why', async () => {
    const chat = newProbe();
    const home = await calendarHome({ adapters: [textChannel(CHAT, chat)] });
    h = home;
    await home.must(['channels', 'connect', OTHER_SLUG, CHAT], person);
    await home.addJoiner(SPARE_JOINER, OTHER_SLUG);
    const { llm } = await home.withStore(async (_meetings, store) => (await readSettings(store)).document.adapters);
    await home.withStore(async (_meetings, store) => {
      const { document } = await readSettings(store);
      await writeSettings(store, { ...document, adapters: { ...document.adapters, ...(llm && { llm }) } });
    }, OTHER_SLUG);
    const service = await home.open();
    const join = async (slug: string, way_in: string) => {
      const joined = await service.confirmed('meetings.join', { slug, way_in });
      expect(joined.status, JSON.stringify(joined.body)).toBe(200);
      return joined.body.data.id as string;
    };
    const stateOf = async (slug: string, id: string) =>
      (await service.call('meetings.show', { slug, id })).body.data.meeting;
    const first = await join(SLUG, LINK);
    await expect.poll(async () => (await stateOf(SLUG, first)).state).toBe('in_meeting');
    const second = await join(OTHER_SLUG, `${LINK}${LINK.includes('?') ? '&' : '?'}authuser=1`);
    await expect.poll(async () => (await stateOf(OTHER_SLUG, second)).state).toBe('failed');
    expect((await stateOf(OTHER_SLUG, second)).reason).toBe('already_there');
    expect(home.spare.joinCalls).toBe(0);
    const told = () => chat.notices.map(({ text }) => text).filter((text) => text.includes(`${SLUG} is in it already`));
    await expect.poll(told).toHaveLength(1);
    expect(told()[0]).not.toContain('zoom');
  });

  it('killed a moment ago, its host name another now: it goes back in once nobody says that it is there', async () => {
    const home = await calendarHome();
    h = home;
    await home.open();
    home.calendar.events = [invite(home.in(10))];
    await home.pass(6 * MINUTE);
    await home.pass(3.5 * MINUTE);
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
    await kill(home);
    const id = (await home.withStore((meetings) => meetings.list(5)))[0]?.id;
    const receptionist = await home.withStore(async (_meetings, store) => store.receptionistId);
    const registry = await openStore(join(home.home, INSTANCE_DB));
    const seen = (ago: number) => new Date(Date.now() - ago).toISOString();
    await registry.run(
      `insert into meeting_ways_live (holder, receptionist_id, meeting_id, way, start_id, seen_at)
         values ('killed', ?, ?, ?, 'the-start-before', ?)`,
      [receptionist, id, LINK_JOINER, seen(1000)],
    );
    await home.open();
    await home.pass(MINUTE);
    // It may be another Cardea that is in there: nothing is touched.
    expect(home.link.joinCalls).toBe(1);
    expect((await home.states())[0]?.[0]).toBe('in_meeting');

    await registry.run('update meeting_ways_live set seen_at = ?', [seen(HOLDER_GONE_MS + 1000)]);
    await registry.close();
    const awake = performance.now();
    let looks = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => {
      looks += 1;
      return awake + looks * RENEW_MS;
    });
    // One look is left out while the one before it still runs, as on a busy machine: time goes on until it is in.
    try {
      await expect
        .poll(async () => {
          if (home.link.joinCalls < 2) await home.pass(RENEW_MS);
          return home.link.joinCalls;
        })
        .toBe(2);
    } finally {
      clock.mockRestore();
    }
    await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
    expect(home.link.effectiveLeaves).toBeGreaterThanOrEqual(1);
  });
});

describe('one that woke up after another took its meeting over (PANT-4311)', () => {
  it.each([
    { same: true, says: 'its own meeting' },
    { same: false, says: 'another entry for the room' },
  ])('goes without a word, and leaves $says to the other one', async ({ same }) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const home = await calendarHome();
    h = home;
    try {
      await home.open();
      home.calendar.events = [invite(home.in(10))];
      await home.pass(6 * MINUTE);
      await home.pass(3.5 * MINUTE);
      await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
      await expect.poll(() => home.media().spoken.length).toBeGreaterThan(0);
      const said = home.media().spoken.length;
      const id = (await home.withStore((meetings) => meetings.list(5)))[0]?.id as string;
      const rows = () =>
        home.withStore(async (_meetings, store) => ({
          run: await store.all('select meeting_id, leaving from meeting_runs'),
          states: await store.all('select state, reason from meeting_states order by idx'),
          calls: await store.all('select id from calls'),
        }));
      const before = await rows();
      const registry = await openStore(join(home.home, INSTANCE_DB));
      const [row] = await registry.all<{ receptionist_id: string }>('select * from meeting_ways_live');
      const rooms = await registry.all<{ room: string }>('select room from meeting_way_rooms');
      await registry.run('delete from meeting_ways_live');
      await registry.run(
        `insert into meeting_ways_live (holder, receptionist_id, meeting_id, way, start_id, seen_at)
             values ('other', ?, ?, ?, 'another-start', ?)`,
        [row?.receptionist_id ?? '', same ? id : 'other-entry', LINK_JOINER, new Date().toISOString()],
      );
      for (const { room } of rooms)
        await registry.run("insert into meeting_way_rooms (holder, room) values ('other', ?)", [room]);
      await registry.close();
      vi.advanceTimersByTime(RENEW_MS);
      await expect.poll(() => home.link.effectiveLeaves).toBe(1);
      await home.quiet();
      expect(home.media().spoken).toHaveLength(said);
      if (same) expect(await rows()).toEqual(before);
      else await expect.poll(async () => (await home.states())[0]).toEqual(['ended', 'lost']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('sent in by hand while whoever was in there has fallen silent (PANT-4311)', () => {
  it.each(['leave', 'close'] as const)('%s ends the wait at once, and the meeting with it', async (how) => {
    const home = await calendarHome();
    h = home;
    const service = await home.open();
    const receptionist = await home.withStore(async (_meetings, store) => store.receptionistId);
    const registry = await openStore(join(home.home, INSTANCE_DB));
    const { contact_salt: salt } = (await registry.get<{ contact_salt: string }>(
      "select value as contact_salt from meta where key = 'contact_salt'",
    )) ?? { contact_salt: '' };
    await registry.run(
      `insert into meeting_ways_live (holder, receptionist_id, meeting_id, way, start_id, seen_at)
         values ('killed', ?, 'before', ?, 'the-start-before', ?)`,
      [receptionist, LINK_JOINER, new Date(Date.now() - HOLDER_GONE_MS - 1000).toISOString()],
    );
    for (const room of roomKeys(salt, 'zoom', { link: LINK }))
      await registry.run("insert into meeting_way_rooms (holder, room) values ('killed', ?)", [room]);
    await registry.close();
    // Nobody moves the clock: whatever waits for it waits for ever.
    const joined = await service.confirmed('meetings.join', { slug: SLUG, way_in: LINK });
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    expect(joined.body.data.state).toBe('joining');
    expect(home.link.joinCalls).toBe(0);
    if (how === 'leave') await service.confirmed('meetings.leave', { slug: SLUG, id: joined.body.data.id });
    else await home.started.shift()?.close();
    expect((await home.states())[0]).toEqual(['ended', how === 'leave' ? 'cancelled' : 'drain']);
    expect(home.link.joinCalls).toBe(0);
  });
});

describe('nothing that costs money without a yes to that (PANT-4311)', () => {
  const NUMBER = 'Dial-in: +1 646-555-0142\nMeeting ID: 000 0000 0000\nPasscode: 4815162342';

  it('Zoom on the list of services dials nowhere while `meetings.dial_in.notes` is off', async () => {
    const work: OwnCalendar = { name: 'Work', events: [], owned: true };
    const WORK = 'work@example.com';
    const home = await calendarHome({ calendar: calendarDouble([], new Map([[WORK, work]])) });
    h = home;
    await home.addPhone();
    await home.set('meetings.notes_services', 'google_meet,zoom');
    await home.set('meetings.orders.zoom', 'dial_in,browser');
    const service = await home.open();
    const own = { attendees: [{ address: 'someone@example.net' }], answer: 'accepted' as const, private: false };
    work.events = [
      invite(home.in(60), {
        ...own,
        link: LINK,
        text: { summary: 'Example planning', description: `${LINK}\n${NUMBER}`, location: '' },
      }),
      invite(home.in(200), {
        ...own,
        uid: 'event-0002@example.com',
        text: { summary: 'Example review', description: NUMBER.replace('Dial-in', 'Zoom dial-in'), location: '' },
      }),
    ];
    await home.must(['meetings', 'yours', 'notes', SLUG, '--calendars', WORK], person);
    await home.pass(MINUTE);
    expect((await service.call('meetings.sync', { slug: SLUG })).status).toBe(200);
    expect(await home.states()).toEqual([['scheduled', 'your_meeting']]);
    await home.pass(59 * MINUTE);
    await expect.poll(() => home.link.joinCalls).toBe(1);
    expect(home.dial.joinCalls).toBe(0);
  });

  it('an order that can phone says in its approval that calling costs money', async () => {
    const home = await calendarHome();
    h = home;
    const summary = async (key: string, value: string) => {
      const asked = await home.api('settings.set', { slug: SLUG, key, value });
      expect(asked.status, JSON.stringify(asked.body)).toBe(202);
      return JSON.stringify(asked.body);
    };
    expect(await summary('meetings.orders.zoom', 'dial_in,hosted')).toContain('Calling a number costs money.');
    expect(await summary('meetings.order', 'browser,dial_in')).toContain('Calling a number costs money.');
    expect(await summary('meetings.orders.teams', 'browser,hosted')).not.toContain('costs money');
  });
});
