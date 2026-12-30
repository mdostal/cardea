// PANT-3758: the operator's own calendars on the Meetings page. Two calendars with one shared meeting list it
// once; sending plans one join, however often it is pressed; without it nothing is joined or stored; and nobody
// without `read_sensitive` reads a word of it.
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpServer } from '../../src/control/mcp/server.js';
import { operations } from '../../src/operations/index.js';
import { bindOperations } from '../../src/operations/registry.js';
import { readCalendarPolicy } from '../../src/policy/index.js';
import { type CalendarHome, calendarHome } from '../meetings/service-rig.js';
import { MINUTE } from '../meetings/store-rig.js';
import { signInBrowser } from '../support/browser-session.js';
import {
  calendarDouble,
  DESK,
  HOST,
  invite,
  moved,
  OTHER_WAY_IN,
  type OwnCalendar,
  WAY_IN,
} from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';

const WORK = 'work@example.com';
const HOME = 'home@example.com';
const PRIVATE = 'MARKER-PRIVATE-planning';
const DAY = 24 * 60;

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const mine = (start: number, uid: string, link = WAY_IN) =>
  invite(start, {
    uid,
    link,
    attendees: [{ address: 'someone-private@example.net' }],
    text: { summary: `${PRIVATE} ${uid}`, description: '', location: link },
  });

/** A home whose account has two calendars with one meeting on both, and one on the second only. */
async function rig() {
  const own = new Map<string, OwnCalendar>([
    [WORK, { name: 'MARKER-NAME Work', events: [] }],
    [HOME, { name: 'MARKER-NAME Home', events: [] }],
  ]);
  const home = await calendarHome({ calendar: calendarDouble([], own) });
  h = home;
  const shared = mine(home.in(120), 'shared@example.com');
  const [work, private_] = [own.get(WORK), own.get(HOME)] as [OwnCalendar, OwnCalendar];
  work.events = [shared];
  // The second calendar has a copy under another name, as an imported event has, and one of its own.
  private_.events = [
    { ...shared, uid: 'copy@example.com' },
    mine(home.in(240), 'second@example.com', OTHER_WAY_IN),
    {
      ...mine(home.in(300), 'dentist@example.com'),
      text: { summary: 'MARKER-DENTIST', description: '', location: '' },
    },
  ];
  const service = await home.open();
  const choose = (show: string[], busy?: string[]) =>
    service.confirmed('meetings.yours.choose', { slug: SLUG, show, ...(busy === undefined ? {} : { busy }) });
  const list = async () => (await service.call('meetings.yours.list', { slug: SLUG })).body;
  const rows = () =>
    home.withStore((_meetings, store) =>
      store.all<{ id: string; state: string; reason: string | null; starts_at: string; title: string }>(
        'select id, state, reason, starts_at, title from meetings order by starts_at',
      ),
    );
  /** The next read of the calendars, past the pause between two. */
  const sync = async () => {
    await home.pass(MINUTE);
    const synced = await service.call('meetings.sync', { slug: SLUG });
    expect(synced.status, JSON.stringify(synced.body)).toBe(200);
  };
  return { home, service, work, private_, shared, choose, list, rows, sync };
}

describe('your calendars (PANT-3758)', () => {
  it('a shared meeting is listed once, and sending plans one join', async () => {
    const { home, service, choose, list, rows, sync } = await rig();
    expect((await list()).data).toMatchObject({ chosen: 0, meetings: [], problem: null });
    const offered = (await service.call('meetings.yours.calendars', { slug: SLUG })).body;
    expect(offered.data.calendars.map((one: { id: string; shown: boolean }) => [one.id, one.shown])).toEqual([
      [WORK, false],
      [HOME, false],
    ]);
    expect(offered.untrusted['calendars[0].name'].text).toBe('MARKER-NAME Work');

    expect((await choose([WORK, HOME])).body.data).toMatchObject({ changed: true, shown: 2 });
    const { data, untrusted } = await list();
    expect(data.meetings).toHaveLength(2);
    expect(data.meetings.map((one: { planned: unknown }) => one.planned)).toEqual([null, null]);
    expect(JSON.stringify(data)).not.toContain('MARKER');
    expect(untrusted['meetings[0].title'].text).toContain(PRIVATE);
    expect(untrusted['meetings[0].calendar'].text).toBe('MARKER-NAME Work, MARKER-NAME Home');

    // Nothing pressed: nothing is stored or joined, whatever the calendar loop does.
    await sync();
    expect(await rows()).toEqual([]);

    const id = data.meetings[0].id as string;
    const pressed = await Promise.all(
      [1, 2, 3].map(() => service.confirmed('meetings.yours.send', { slug: SLUG, id })),
    );
    expect(pressed.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(pressed.filter(({ body }) => body.data.changed)).toHaveLength(1);
    expect(new Set(pressed.map(({ body }) => body.data.id)).size).toBe(1);
    expect(await rows()).toMatchObject([{ state: 'scheduled', reason: 'operator' }]);
    expect((await list()).data.meetings[0].planned).toEqual({ id: pressed[0]?.body.data.id, state: 'scheduled' });

    await sync();
    expect(await rows()).toMatchObject([{ state: 'scheduled' }]);
    await home.pass(118 * MINUTE);
    expect(home.link.media).toHaveLength(1);
    expect(await rows()).toHaveLength(1);
  });

  it('every way of sending writes down the calendar, also for a meeting already planned (PANT-4525)', async () => {
    const { home, service, shared, choose, list, rows, sync } = await rig();
    await choose([WORK]);
    // The receptionist is invited to the same meeting and has it planned.
    home.calendar.events = [{ ...shared, organiser: { address: HOST }, attendees: [{ address: DESK }] }];
    await sync();
    expect(await rows()).toMatchObject([{ state: 'scheduled' }]);
    const id = (await rows())[0]?.id as string;
    const how = async () => (await service.call('meetings.stance.status', { slug: SLUG, id })).body.data.meeting;
    expect((await how()).operator).toBeUndefined();

    const row = (await list()).data.meetings[0].id as string;
    const send = (extra = {}) => service.confirmed('meetings.yours.send', { slug: SLUG, id: row, ...extra });
    expect((await send()).body.data).toMatchObject({ id, state: 'scheduled', changed: false });
    expect(await how()).toMatchObject({ stance: 'meeting', stance_from: 'operator', operator: 'expected' });
    // "Will you be there yourself?" answered with no.
    await send({ operator_there: 'no' });
    expect(await how()).toMatchObject({ stance_from: 'receptionist', operator: 'away' });
    await sync();
    expect(await rows()).toMatchObject([{ id, state: 'scheduled' }]);
  });

  it('a meeting it was sent to is followed when it moves, and dropped when it is cancelled', async () => {
    const { home, service, work, private_, shared, choose, list, rows, sync } = await rig();
    private_.events = [];
    await choose([WORK]);
    const [{ id }] = (await list()).data.meetings;
    await service.confirmed('meetings.yours.send', { slug: SLUG, id });

    // A single event that moves is known by its new start.
    const later = { ...moved(shared, home.in(180)), originalStart: new Date(home.in(180)).toISOString() };
    work.events = [later];
    await sync();
    expect(await rows()).toMatchObject([{ state: 'scheduled', reason: 'operator', starts_at: later.start }]);

    // A calendar that cannot be read says nothing about it.
    work.failure = 'provider_error';
    work.events = [];
    await sync();
    expect(await rows()).toMatchObject([{ state: 'scheduled' }]);
    delete work.failure;
    await sync();
    expect(await rows()).toMatchObject([{ state: 'cancelled', reason: 'cancelled' }]);
    // Back again some days later: it is still sent for.
    work.events = [{ ...moved(later, home.in(4 * DAY)), originalStart: new Date(home.in(4 * DAY)).toISOString() }];
    await sync();
    expect(await rows()).toMatchObject([{ state: 'scheduled', reason: 'operator' }]);
  });

  it('says before the press that a joiner cannot go into Zoom, and Send refuses it (PANT-3879)', async () => {
    const { home, service, work, shared, choose, list, rows } = await rig();
    await choose([WORK]);
    const meet = mine(home.in(400), 'meet@example.com', 'https://meet.google.com/abc-defg-hij');
    work.events = [shared, meet];
    let botRuns = false;
    const asked: string[] = [];
    Object.assign(home.link, {
      setup: () => '',
      check: async () => ({ ok: true }),
      reaches: async (platform: string) => {
        asked.push(platform);
        return botRuns;
      },
    });
    const blocked = async () => (await list()).data.meetings.map((one: { blocked: string | null }) => one.blocked);
    const said = 'The assistant cannot go into Zoom yet. Have it dial in by phone, or ask for a Google Meet link.';
    expect(await blocked()).toEqual([said, null]);
    // Google Meet is not asked about, and the question is asked once for the platform.
    expect(asked).toEqual(['zoom']);

    const [zoom, google] = (await list()).data.meetings;
    const refused = await service.confirmed('meetings.yours.send', { slug: SLUG, id: zoom.id });
    expect(refused.body.error.message).toBe(said);
    expect(await rows()).toEqual([]);
    expect((await service.confirmed('meetings.yours.send', { slug: SLUG, id: google.id })).status).toBe(200);

    // A way in that is there after all: the separate bot runs, or the invitation has a number to dial.
    botRuns = true;
    expect(await blocked()).toEqual([null, null]);
    botRuns = false;
    await home.addPhone();
    const description = 'Dial by your location\n+1 415 555 0100 US\nMeeting ID: 000 0000 0000\nPasscode: 123456';
    work.events = [{ ...shared, text: { ...shared.text, description } }];
    expect(await blocked()).toEqual([null]);
    const { id } = (await list()).data.meetings[0];
    expect((await service.confirmed('meetings.yours.send', { slug: SLUG, id })).status).toBe(200);
  });

  it('taken back it stays out, also where the receptionist was invited, until it is sent again', async () => {
    const { home, service, work, shared, choose, list, rows, sync } = await rig();
    home.calendar.events = [invite(home.in(120), { uid: shared.uid })];
    await choose([WORK]);
    await sync();
    const [row] = (await list()).data.meetings;
    expect(row.planned.state).toBe('scheduled');
    const planned = row.planned.id;
    const back = () => service.call('meetings.yours.unsend', { slug: SLUG, id: planned });
    expect((await back()).body.data).toEqual({ id: planned, state: 'cancelled', changed: true });
    expect((await back()).body.data.changed).toBe(false);
    await sync();
    expect(await rows()).toMatchObject([{ state: 'cancelled', reason: 'operator' }]);

    const again = await service.confirmed('meetings.yours.send', { slug: SLUG, id: row.id });
    expect(again.body.data).toEqual({ id: planned, state: 'scheduled', changed: true });
    work.events = [];
    await sync();
    expect(await rows()).toMatchObject([{ state: 'scheduled' }]);
    const gone = await service.confirmed('meetings.yours.send', { slug: SLUG, id: 'x'.repeat(32) });
    expect(gone.body.error.message).toContain('not on the calendars you chose');
  });

  it('is read only with read_sensitive, and an AI client sends only where it may join', async () => {
    const { home, service, choose, list } = await rig();
    await choose([WORK]);
    const [{ id }] = (await list()).data.meetings;
    for (const name of ['meetings.yours.list', 'meetings.yours.calendars']) {
      const token = { id: 'sha256:test', scopes: ['read', 'write', 'admin'] as const, receptionists: 'all' as const };
      const bound = bindOperations(operations, token);
      const ctx = { home: home.home, actor: 'operator', via: 'api', services: home.services } as never;
      await expect(bound.invoke(ctx, name, { slug: SLUG }), name).rejects.toThrow('forbidden for this token');
    }
    const reading = createMcpServer(operations, { home: home.home, services: home.services });
    const names = reading.operations.map(({ name }) => name).filter((name) => name.startsWith('meetings.yours'));
    await reading.close();
    expect(names).toEqual([]);
    // What a `read` caller sees of a meeting nobody was sent to: nothing.
    for (const name of ['meetings.list', 'settings.show']) {
      const answer = JSON.stringify((await service.call(name, { slug: SLUG })).body);
      expect(answer, name).not.toContain('MARKER-P');
      expect(answer, name).not.toContain(WORK);
    }

    await home.set('meetings.ai_clients_may_join', 'false');
    const asked = await home.mcp.callTool('meetings.yours.send', { slug: SLUG, id });
    const confirm = JSON.stringify(asked).match(/Have studio join this meeting[^"\\]*person\./)?.[0];
    expect(confirm).toBeDefined();
    const refused = await home.mcp.callTool('meetings.yours.send', { slug: SLUG, id, confirm });
    expect(JSON.stringify(refused)).toContain('not allowed to approve or join');
  });

  it('counts a calendar as busy, and asks for approval before it no longer does', async () => {
    const { home, private_, choose } = await rig();
    expect((await choose([WORK], [WORK, HOME])).body.data.changed).toBe(true);
    expect(readCalendarPolicy(home.home, SLUG)?.policy.busy_calendars).toEqual([WORK, HOME]);
    const browser = await signInBrowser({ operatorUrl: home.started.at(-1)?.operatorUrl ?? '', h: home });
    const asked = await browser.confirmed('meetings.yours.choose', { slug: SLUG, show: [WORK], busy: [WORK] });
    expect(asked.status).toBe(202);
    expect(JSON.stringify(asked.body)).not.toContain(WORK);
    expect(readCalendarPolicy(home.home, SLUG)?.policy.busy_calendars).toEqual([WORK, HOME]);
    // The busy times hold a start and an end, and no word of the meeting.
    const busy = await home.services.calendarBusy?.(
      home.home,
      SLUG as never,
      [HOME],
      { from: new Date(home.in(0)).toISOString(), to: new Date(home.in(DAY)).toISOString() },
      AbortSignal.timeout(5_000),
    );
    expect(busy?.intervals.length).toBeGreaterThan(0);
    for (const one of busy?.intervals ?? []) expect(Object.keys(one).sort()).toEqual(['end', 'start']);

    // One whose times cannot be read is refused: it would leave no time to offer.
    private_.failure = 'provider_error';
    const refused = await choose([WORK], [WORK, HOME, 'other@example.com']);
    expect(refused.body.error.message).toContain('nothing changed');
    expect(readCalendarPolicy(home.home, SLUG)?.policy.busy_calendars).toEqual([WORK, HOME]);
  });

  it('says what is missing when no calendar account offers other calendars', async () => {
    h = await calendarHome();
    const service = await h.open();
    const { data } = (await service.call('meetings.yours.calendars', { slug: SLUG })).body;
    expect(data).toMatchObject({ calendars: [], problem: { code: 'not_connected' } });
    expect(data.problem.fix).toContain('Connect Google');
  });
});
