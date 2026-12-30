// PANT-4248: "Take notes in my meetings". The operator switches it on for a calendar; from then on the receptionist
// goes, only to take notes, to the Google Meet meetings they organised or accepted, and to nothing else.
import { afterEach, describe, expect, it } from 'vitest';
import type { CalendarEvent } from '../../src/contracts/calendar.js';
import { CHAT } from '../channels/harness.js';
import { newProbe, textChannel } from '../channels/support.js';
import { OTHER_SLUG, person } from '../operations/meetings-home.js';
import { signInBrowser } from '../support/browser-session.js';
import { calendarDouble, DESK, invite, type OwnCalendar, STRANGER } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';
import { type CalendarHome, calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

const WORK = 'work@example.com';
const TEAM = 'team@example.com';
const MEET = 'https://meet.google.com/abc-defg-hij';
const OTHER_MEET = 'https://meet.google.com/xyz-mnop-qrs';
const DAY = 24 * 60;

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** An event of the operator's calendar: accepted, not private, half an hour, on Google Meet. */
const mine = (start: number, name: string, change: Partial<CalendarEvent> & { link?: string } = {}) =>
  invite(start, {
    uid: `${name}@example.com`,
    link: MEET,
    attendees: [{ address: 'someone@example.net' }],
    text: { summary: `MARKER-TITLE ${name}`, description: '', location: change.link ?? MEET },
    answer: 'accepted',
    private: false,
    ...change,
  });

async function rig() {
  const own = new Map<string, OwnCalendar>([
    [WORK, { name: 'Work', events: [], owned: true }],
    [TEAM, { name: 'Team', events: [] }],
  ]);
  const chat = newProbe();
  const home = await calendarHome({ calendar: calendarDouble([], own), adapters: [textChannel(CHAT, chat)] });
  h = home;
  await home.must(['channels', 'connect', SLUG, CHAT], person);
  const work = own.get(WORK) as OwnCalendar;
  const service = await home.open();
  const rows = (name = SLUG) =>
    home.withStore(
      async (_meetings, store) =>
        (
          await store.all<{ uid: string; state: string; reason: string | null }>(
            'select event_uid as uid, state, reason from meetings order by starts_at, event_uid',
          )
        ).map(({ uid, state, reason }) => [uid.replace('@example.com', ''), state, reason]),
      name,
    );
  const sync = async (name = SLUG) => {
    await home.pass(MINUTE);
    const synced = await service.call('meetings.sync', { slug: name });
    expect(synced.status, JSON.stringify(synced.body)).toBe(200);
  };
  const on = (name = SLUG, ...more: string[]) =>
    home.must(['meetings', 'yours', 'notes', name, '--calendars', WORK, ...more], person);
  const list = async (name = SLUG) => {
    const { data } = (await service.call('meetings.yours.list', { slug: name })).body;
    return data.meetings as {
      id: string;
      starts_at: string;
      notes: string | null;
      planned: { id: string; state: string } | null;
    }[];
  };
  const notes = async (name = SLUG) => (await list(name)).map((one) => one.notes);
  return { home, service, own, work, chat, rows, sync, on, list, notes };
}

describe('take notes in my meetings (PANT-4248)', () => {
  it('joins an accepted Google Meet meeting without a press, only to take notes', async () => {
    const { home, work, rows, sync, on, notes } = await rig();
    work.events = [mine(home.in(30), 'planning')];
    await sync();
    expect(await rows()).toEqual([]);

    await on();
    expect(await notes()).toEqual(['soon']);
    await sync();
    expect(await rows()).toEqual([['planning', 'scheduled', 'your_meeting']]);
    expect(await notes()).toEqual(['goes']);
    await home.pass(28 * MINUTE);
    await expect.poll(() => home.link.media.length).toBe(1);
    await expect.poll(() => home.media().spoken.length).toBeGreaterThan(0);
    expect(home.media().spoken[0]).toContain('I take notes.');
    expect(home.media().spoken[0]).not.toMatch(/help/i);
  });

  it('each meeting service is approved by itself, and goes by its own ways (PANT-4311)', async () => {
    const { home, work, rows, sync, on, notes } = await rig();
    await on(SLUG, '--per-day', '8');
    work.events = [
      mine(home.in(60), 'zoom', { link: 'https://example.zoom.us/j/00000000000' }),
      mine(home.in(120), 'teams', { link: 'https://teams.microsoft.com/meet/2345678901234?p=Abc' }),
      mine(home.in(180), 'meet'),
    ];
    await sync();
    expect(await rows()).toEqual([['meet', 'scheduled', 'your_meeting']]);

    // A yes to Zoom is none to Teams, and a script or an API call cannot give it.
    const change = ['settings', 'set', SLUG, 'meetings.notes_services', 'google_meet,zoom'];
    expect((await home.run([...change, '--yes'], { isTerminal: false })).exitCode).not.toBe(0);
    expect((await home.api('settings.set', { slug: SLUG, key: change[3], value: change[4] })).status).toBe(202);
    await sync();
    expect(await rows()).toEqual([['meet', 'scheduled', 'your_meeting']]);
    await home.must(change, person);
    await sync();
    expect(await rows()).toEqual([
      ['zoom', 'scheduled', 'your_meeting'],
      ['meet', 'scheduled', 'your_meeting'],
    ]);
    expect(await notes()).toEqual(['goes', 'no_meet_link', 'goes']);
    // It goes in by the ways of Zoom, only to take notes.
    await home.pass(58 * MINUTE);
    await expect.poll(() => home.link.media.length).toBe(1);
    await expect.poll(() => home.media().spoken[0] ?? '').toContain('I take notes.');
  });

  it('a service with no way set up is not planned, whatever was approved (PANT-4311)', async () => {
    const { home, work, rows, sync, on } = await rig();
    await on();
    await home.set('meetings.notes_services', 'google_meet,zoom');
    await home.set('meetings.orders.zoom', 'dial_in,this_computer');
    work.events = [
      mine(home.in(60), 'zoom', { link: 'https://example.zoom.us/j/00000000000' }),
      mine(home.in(120), 'meet'),
    ];
    await sync();
    expect(await rows()).toEqual([['meet', 'scheduled', 'your_meeting']]);
  });

  it('never joins what is unanswered, declined, private or not known, and a stranger uses up no join', async () => {
    const { home, work, rows, sync, on, notes } = await rig();
    await on(SLUG, '--per-day', '8');
    await home.set('meetings.max_joins_per_day', '1');
    const at = (n: number) => home.in(60 + n * 40);
    const { answer: _none, ...silent } = mine(at(5), 'no-answer');
    const { private: _unknown, ...unmarked } = mine(at(6), 'no-mark');
    work.events = [
      mine(at(0), 'stranger', { organiser: { address: STRANGER }, answer: 'unanswered' }),
      mine(at(1), 'maybe', { answer: 'tentative' }),
      mine(at(2), 'declined', { answer: 'declined' }),
      mine(at(3), 'private', { private: true }),
      mine(at(4), 'zoom', { link: 'https://example.zoom.us/j/00000000000' }),
      silent,
      unmarked,
      mine(at(7), 'mine', { answer: 'organised' }),
    ];
    await sync();
    // One join a day is allowed, and the one meeting that is theirs still has it.
    expect(await rows()).toEqual([['mine', 'scheduled', 'your_meeting']]);
    expect(await notes()).toEqual([
      'unanswered',
      'unanswered',
      'declined',
      'private',
      'no_meet_link',
      'unknown',
      'unknown',
      'goes',
    ]);
    await home.pass(60 * MINUTE);
    expect(home.link.media).toHaveLength(0);
  });

  it('follows the answer: accepted later it goes, declined later it does not', async () => {
    const { home, work, rows, sync, on } = await rig();
    await on();
    work.events = [mine(home.in(90), 'planning', { answer: 'unanswered' })];
    await sync();
    expect(await rows()).toEqual([]);
    work.events = [mine(home.in(90), 'planning')];
    await sync();
    expect(await rows()).toEqual([['planning', 'scheduled', 'your_meeting']]);
    // A calendar that does not answer changes nothing.
    work.failure = 'provider_error';
    await sync();
    expect(await rows()).toEqual([['planning', 'scheduled', 'your_meeting']]);
    delete work.failure;
    work.events = [mine(home.in(90), 'planning', { answer: 'declined' })];
    await sync();
    expect(await rows()).toEqual([['planning', 'cancelled', 'cancelled']]);
    work.events = [mine(home.in(90), 'planning')];
    await sync();
    expect(await rows()).toEqual([['planning', 'scheduled', 'your_meeting']]);
    work.events = [];
    await sync();
    expect(await rows()).toEqual([['planning', 'cancelled', 'cancelled']]);
  });

  it('two that overlap: says beforehand which one has nobody, and the operator can choose', async () => {
    const { home, service, work, chat, rows, sync, on, list, notes } = await rig();
    await on();
    const first = mine(home.in(120), 'first');
    const second = mine(home.in(135), 'second', { link: OTHER_MEET });
    work.events = [second, first];
    await sync();
    expect(await rows()).toEqual([
      ['first', 'scheduled', 'your_meeting'],
      ['second', 'skipped', 'busy'],
    ]);
    expect(await notes()).toEqual(['goes', 'busy']);
    expect(chat.notices).toEqual([]);
    await home.pass(11 * MINUTE);
    expect(chat.notices).toHaveLength(1);
    const [notice] = chat.notices;
    expect(notice?.text).toContain('Nobody takes notes in one of your meetings:');
    expect(notice?.text).toContain('I am in another meeting then.');
    expect(notice?.text).toContain('Take notes here instead');
    expect(notice?.text).not.toContain('MARKER');
    await sync();
    expect(chat.notices).toHaveLength(1);

    const chosen = (await list())[1];
    const pressed = await service.confirmed('meetings.yours.send', { slug: SLUG, id: chosen?.id, instead: true });
    expect(pressed.body.data).toMatchObject({ state: 'scheduled', changed: true });
    expect(await notes()).toEqual(['busy', 'goes']);
    await sync();
    await home.pass(11 * MINUTE);
    expect(await rows()).toEqual([
      ['first', 'skipped', 'busy'],
      ['second', 'scheduled', 'operator'],
    ]);
    // They chose it: nobody has to tell them that the other one has nobody.
    expect(chat.notices).toHaveLength(1);
    await home.pass(112 * MINUTE);
    await expect.poll(() => home.link.media.length).toBe(1);
    await expect.poll(() => home.media().spoken[0] ?? '').toContain('I take notes.');
    expect((await rows()).map(([, state]) => state)).toEqual(['skipped', 'in_meeting']);
  });

  it('one that begins soon is told at once', async () => {
    const { home, work, chat, sync, on } = await rig();
    await on();
    work.events = [mine(home.in(20), 'first'), mine(home.in(25), 'second', { link: OTHER_MEET })];
    await sync();
    await home.pass(5_000);
    expect(chat.notices).toHaveLength(1);
  });

  it('"Not this one" leaves out that date, and the others of the series are joined', async () => {
    const { home, service, work, rows, sync, on, list, notes } = await rig();
    await on();
    const weekly = (day: number) => ({ ...mine(home.in(day * DAY + 60), 'weekly') });
    work.series = ['weekly@example.com'];
    work.events = [weekly(0), weekly(1), weekly(2)];
    await sync();
    const [, tomorrow] = await list();
    const out = await service.call('meetings.yours.unsend', { slug: SLUG, id: tomorrow?.planned?.id });
    expect(out.body.data).toMatchObject({ state: 'cancelled', changed: true });
    await sync();
    expect((await rows()).map(([, state]) => state)).toEqual(['scheduled', 'cancelled', 'scheduled']);
    expect(await notes()).toEqual(['goes', 'left_out', 'goes']);
    // And back in, when they change their mind.
    await service.confirmed('meetings.yours.send', { slug: SLUG, id: tomorrow?.id, instead: true });
    await sync();
    expect(await notes()).toEqual(['goes', 'goes', 'goes']);
  });

  it('"Not this one" holds when a single event is moved', async () => {
    const { home, service, work, sync, on, list, notes } = await rig();
    await on();
    work.events = [mine(home.in(120), 'planning')];
    await sync();
    const [row] = await list();
    await service.call('meetings.yours.unsend', { slug: SLUG, id: row?.planned?.id });
    work.events = [mine(home.in(180), 'planning')];
    await sync();
    expect(await notes()).toEqual(['left_out']);
    await home.pass(180 * MINUTE);
    expect(home.link.media).toHaveLength(0);
  });

  it('a meeting the receptionist is invited to as well is joined once', async () => {
    const { home, work, rows, sync, on, notes } = await rig();
    await on();
    const event = mine(home.in(60), 'planning', { attendees: [{ address: DESK }] });
    // The same event on both calendars, and a second meeting that came to the receptionist under another name.
    const copy = mine(home.in(180), 'imported');
    home.calendar.events = [event, { ...copy, uid: 'invited@example.com', attendees: [{ address: DESK }] }];
    work.events = [event, copy];
    await sync();
    // It was asked in by name, so it goes as somebody invited.
    expect(await rows()).toEqual([
      ['planning', 'scheduled', 'trusted_organiser'],
      ['invited', 'scheduled', 'trusted_organiser'],
    ]);
    expect(await notes()).toEqual([null, null]);
    await home.pass(59 * MINUTE);
    await expect.poll(() => home.link.media.length).toBe(1);
  });

  it('invited only after it was planned, it is still joined once', async () => {
    const { home, work, rows, sync, on } = await rig();
    await on();
    const copy = mine(home.in(60), 'planning');
    work.events = [copy];
    await sync();
    home.calendar.events = [{ ...copy, uid: 'invited@example.com', attendees: [{ address: DESK }] }];
    await sync();
    expect(await rows()).toEqual([
      ['invited', 'scheduled', 'trusted_organiser'],
      ['planning', 'cancelled', 'cancelled'],
    ]);
  });

  it('an invitation that would wait for the operator is joined for notes instead', async () => {
    const { home, work, rows, sync, on } = await rig();
    await home.set('meetings.auto_join', 'trusted_organisers');
    await on();
    const event = mine(home.in(60), 'planning', { organiser: { address: STRANGER }, attendees: [{ address: DESK }] });
    home.calendar.events = [event];
    work.events = [event];
    await sync();
    expect(await rows()).toEqual([['planning', 'scheduled', 'your_meeting']]);
  });

  it('of a calendar it joins every event of, theirs are joined only for notes', async () => {
    const { home, work, rows, sync, on } = await rig();
    await home.set('meetings.select', 'every_event');
    const event = mine(home.in(60), 'planning');
    const strange = mine(home.in(180), 'stranger', { answer: 'unanswered' });
    home.calendar.events = [event, strange];
    await sync();
    work.events = [event, strange];
    await on();
    await sync();
    expect(await rows()).toEqual([
      ['planning', 'scheduled', 'your_meeting'],
      ['stranger', 'scheduled', 'trusted_organiser'],
    ]);
  });

  it('of two receptionists with the same calendar one goes, and the other takes what overlaps', async () => {
    const { home, service, work, rows, sync, on, notes } = await rig();
    await home.addJoiner(undefined, OTHER_SLUG);
    await home.choose(OTHER_SLUG);
    await on();
    await on(OTHER_SLUG);
    work.events = [mine(home.in(120), 'first'), mine(home.in(135), 'second', { link: OTHER_MEET })];
    await sync();
    await sync(OTHER_SLUG);
    expect(await rows()).toEqual([
      ['first', 'scheduled', 'your_meeting'],
      ['second', 'skipped', 'busy'],
    ]);
    expect(await rows(OTHER_SLUG)).toEqual([['second', 'scheduled', 'your_meeting']]);
    await sync();
    expect(await notes()).toEqual(['goes', 'other_receptionist']);
    expect(await notes(OTHER_SLUG)).toEqual(['other_receptionist', 'goes']);

    // Off for the first one: the second may have its meeting, but has another one then.
    await service.confirmed('meetings.yours.notes', { slug: SLUG, calendars: [] });
    expect((await rows())[0]).toEqual(['first', 'cancelled', 'cancelled']);
    work.events = [mine(home.in(120), 'first')];
    await sync(OTHER_SLUG);
    expect((await rows(OTHER_SLUG))[0]).toEqual(['first', 'scheduled', 'your_meeting']);
  });

  it('turning it on, one more calendar and a higher number a day wait for a person', async () => {
    const { home, service, own } = await rig();
    (own.get(TEAM) as OwnCalendar).owned = true;
    const settings = async () => {
      const { data } = (await service.call('settings.show', { slug: SLUG })).body;
      const value = (name: string) => data.settings.find((one: { setting: string }) => one.setting === name)?.value;
      return [value('meetings.notes_calendars'), value('meetings.max_joins_per_day')];
    };
    const browser = await signInBrowser({ operatorUrl: home.started.at(-1)?.operatorUrl ?? '', h: home });
    const ask = (input: object) => browser.confirmed('meetings.yours.notes', { slug: SLUG, ...input });
    const waits = async (input: object) => {
      const before = await settings();
      const asked = await ask(input);
      expect(asked.status, JSON.stringify(asked.body)).toBe(202);
      expect(JSON.stringify(asked.body)).not.toContain(WORK);
      const byMcp = JSON.stringify(await home.mcp.callTool('meetings.yours.notes', { slug: SLUG, ...input }));
      expect(byMcp).toContain('approval');
      expect(await settings()).toEqual(before);
    };
    await waits({ calendars: [WORK] });
    await home.must(['meetings', 'yours', 'notes', SLUG, '--calendars', WORK, '--per-day', '10'], person);
    expect(await settings()).toEqual([1, 10]);
    await waits({ calendars: [WORK, TEAM] });
    await waits({ calendars: [TEAM] });
    await waits({ calendars: [WORK], per_day: 11 });
    // Less of it needs nobody.
    expect((await ask({ calendars: [WORK], per_day: 5 })).body.data).toMatchObject({ changed: true });
    expect((await ask({ calendars: [] })).body.data).toMatchObject({ changed: true, calendars: 0 });
    expect(await settings()).toEqual(['none', 5]);
  });

  it('is not switched on for a calendar that is not the operator’s own', async () => {
    const { home, service } = await rig();
    const { data } = (await service.call('meetings.yours.calendars', { slug: SLUG })).body;
    expect(data.calendars.map((one: { id: string; can_note: boolean }) => [one.id, one.can_note])).toEqual([
      [WORK, true],
      [TEAM, false],
    ]);
    const run = await home.run(['meetings', 'yours', 'notes', SLUG, '--calendars', TEAM], person);
    expect(run.err).toContain('only be taken for a calendar of your own');
  });
});
