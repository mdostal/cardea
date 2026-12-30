// PANT-4256 around one calendar: a meeting whose only way in is a phone number. Nothing is dialled until the operator
// allowed it; one that would take the phone account's last call waits for them; "take notes in my meetings" takes such
// meetings when that is allowed too; and a service that was killed ends its old call before it dials again.
// Scripted phone and calendar, invented names, no network.
import { afterEach, describe, expect, it } from 'vitest';
import { PLIVO } from '../../src/adapters/channel/phone-plivo/adapter.js';
import { allowLastCall } from '../../src/meetings/phone-line.js';
import { CHAT } from '../channels/harness.js';
import { newProbe, textChannel } from '../channels/support.js';
import { person } from '../operations/meetings-home.js';
import { calendarDouble, invite, type OwnCalendar } from '../support/calendar-double.js';
import { SLUG } from '../support/fake-providers.js';
import type { ScriptedRuntimeMedia } from '../support/scripted-joiner.js';
import { kill } from './kill.js';
import { type CalendarHome, type CalendarHomeOptions, calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

const BY_PHONE = 'Dial-in: +1 646-555-0142\nMeeting ID: 000 0000 0000\nPasscode: 4815162342';
const WORK = 'work@example.com';

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const home = async (opts: CalendarHomeOptions = {}) => {
  h = await calendarHome({ realJoiners: true, ...opts });
  return h;
};
const atOnce = (one: CalendarHome, calls: number) =>
  one.must(['settings', 'install', 'set', 'phone_calls_at_once', String(calls)], person);
/** An invitation that names a number and no link. */
const numberOnly = (start: number, change: Parameters<typeof invite>[1] = {}) =>
  invite(start, { text: { summary: 'Example planning', description: BY_PHONE, location: '' }, ...change });
const phoneOf = (one: CalendarHome) => one.dial.media.at(-1) as ScriptedRuntimeMedia;

describe('a meeting that has only a phone number (PANT-4256)', () => {
  it('is not called until calling is allowed, and says how to allow it', async () => {
    const one = await home();
    await one.addPhone({ allowed: false });
    const service = await one.open();
    one.calendar.events = [numberOnly(one.in(10))];
    await one.pass(12 * MINUTE);
    expect(await one.states()).toEqual([['skipped', 'dial_in_off']]);
    expect(one.dial.joinCalls).toBe(0);
    // By hand it is refused in the same words.
    const byHand = await service.confirmed('meetings.join', { slug: SLUG, way_in: '+16465550142,,0000000000#' });
    expect(JSON.stringify(byHand.body.error)).toContain('meetings.dial_in.allowed');
    expect(one.dial.joinCalls).toBe(0);

    await one.set('meetings.dial_in.allowed', 'true');
    one.calendar.events = [numberOnly(one.in(30), { uid: 'event-0002@example.com' })];
    await one.pass(18 * MINUTE);
    await expect.poll(() => one.dial.joinCalls).toBe(1);
    expect(one.dial.lastCall).toBe(false);
  });

  it('that would take the last call waits for the operator; their yes is for that one', async () => {
    const chat = newProbe();
    const one = await home({ adapters: [textChannel(CHAT, chat)] });
    await one.must(['channels', 'connect', SLUG, CHAT], person);
    await one.addPhone({ adapter: PLIVO });
    await atOnce(one, 1);
    const service = await one.open();
    one.calendar.events = [numberOnly(one.in(40)), numberOnly(one.in(100), { uid: 'event-0002@example.com' })];
    await one.pass(6 * MINUTE);
    await expect
      .poll(() => one.states())
      .toEqual([
        ['held', 'no_line_free'],
        ['held', 'no_line_free'],
      ]);
    // Told beforehand, once for both, with the times and nothing of the invitation.
    const told = () => chat.notices.map(({ text }) => text).filter((text) => text.includes('last call'));
    await expect.poll(told).toHaveLength(1);
    expect(told()[0]).toContain('Whoever calls you during that time gets no ring');
    expect(told()[0]).not.toContain('Example planning');
    const byHand = { slug: SLUG, way_in: '+16465550142,,0000000000#' };
    const refused = await service.confirmed('meetings.join', byHand);
    expect(JSON.stringify(refused.body.error)).toContain('whoever calls you meanwhile gets no ring');

    const [{ id } = { id: '' }] = (await one.withStore((meetings) => meetings.list(50))).toSorted((a, b) =>
      a.startsAt.localeCompare(b.startsAt),
    );
    // A yes that does not say what it costs a caller is not taken for one.
    const plain = await service.confirmed('meetings.approve', { slug: SLUG, id });
    expect(JSON.stringify(plain.body.error)).toContain('gets no ring');
    const asked = await service.call('meetings.approve', { slug: SLUG, id, last_call: true });
    expect(asked.body.error.message).toContain('whoever calls meanwhile gets no ring');
    const approved = await service.confirmed('meetings.approve', { slug: SLUG, id, last_call: true });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(
      await one.withStore((_meetings, store) =>
        store.all('select meeting_id from meeting_phone where last_call_at is not null'),
      ),
    ).toEqual([{ meeting_id: id }]);
    await one.pass(MINUTE);
    expect((await one.states()).map(([state]) => state).toSorted()).toEqual(['held', 'scheduled']);
    expect(told()).toHaveLength(1);
  });

  it('can be given the last call while it is only planned', async () => {
    const one = await home();
    await one.addPhone({ adapter: PLIVO });
    const service = await one.open();
    // The account holds two, so nobody was asked.
    one.calendar.events = [
      numberOnly(one.in(10)),
      numberOnly(one.in(100), { uid: 'event-0002@example.com' }),
      invite(one.in(200), { uid: 'event-0003@example.com' }),
    ];
    await one.pass(6 * MINUTE);
    await expect.poll(async () => (await one.states()).map(([state]) => state)).toEqual(Array(3).fill('scheduled'));
    const planned = (await one.withStore((meetings) => meetings.list(50))).toSorted((a, b) =>
      a.startsAt.localeCompare(b.startsAt),
    );
    const [first, second, linked] = planned.map(({ id }) => id);
    const allow = (id: string | undefined) =>
      service.confirmed('meetings.approve', { slug: SLUG, id, last_call: true });
    const allowed = await allow(first);
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
    expect(allowed.body.data).toEqual({ id: first, state: 'scheduled', changed: true });
    expect((await allow(first)).body.data).toEqual({ id: first, state: 'scheduled', changed: false });
    const shown = async (id: string | undefined) =>
      (await service.confirmed('meetings.show', { slug: SLUG, id })).body.data.meeting.last_call;
    expect([await shown(first), await shown(second)]).toEqual([true, false]);
    // What the page offers it for: planned, called over Plivo, allowed, and not given yet.
    const offered = async () =>
      (await service.call('meetings.list', { slug: SLUG })).body.data.meetings
        .filter((row: { can_take_last_call: boolean }) => row.can_take_last_call)
        .map(({ id }: { id: string }) => id);
    expect(await offered()).toEqual([second]);
    await one.set('meetings.dial_in.allowed', 'false');
    expect(await offered()).toEqual([]);
    await one.set('meetings.dial_in.allowed', 'true');
    // One with a link takes no call.
    expect(JSON.stringify((await allow(linked)).body.error)).toContain('no call to allow');
    expect(await shown(linked)).toBe(false);
  });

  it('is called with the last call when it was given it, and back in after a drop without asking', async () => {
    const one = await home();
    await one.addPhone();
    const service = await one.open();
    one.calendar.events = [numberOnly(one.in(30)), numberOnly(one.in(120), { uid: 'event-0002@example.com' })];
    await one.pass(6 * MINUTE);
    await expect.poll(async () => (await one.states()).map(([state]) => state)).toEqual(['scheduled', 'scheduled']);
    const [first, second] = (await one.withStore((meetings) => meetings.list(50)))
      .toSorted((a, b) => a.startsAt.localeCompare(b.startsAt))
      .map(({ id }) => id);
    await one.withStore((_meetings, store) => allowLastCall(store, first ?? '', one.clock.now()));
    const stateOf = async (id: string | undefined) =>
      (await one.withStore((meetings) => meetings.get(id ?? '')))?.state;
    await one.pass(24 * MINUTE);
    await expect.poll(() => stateOf(first)).toBe('in_meeting');
    expect([one.dial.joinCalls, one.dial.lastCall]).toEqual([1, true]);
    await service.confirmed('meetings.leave', { slug: SLUG, id: first });
    await expect.poll(() => stateOf(first)).toBe('ended');

    // Nobody allowed it for the other: its first call leaves one free. The call it held is its own to take again.
    await one.pass(90 * MINUTE);
    await expect.poll(() => stateOf(second)).toBe('in_meeting');
    expect([one.dial.joinCalls, one.dial.lastCall]).toEqual([2, false]);
    phoneOf(one).signal('lost');
    await one.quiet();
    await one.pass(1_000);
    await expect.poll(() => one.dial.joinCalls).toBe(3);
    expect(one.dial.lastCall).toBe(true);
  });

  it('is joined without asking where the account holds two calls, which is what nobody chose means', async () => {
    const one = await home();
    await one.addPhone({ adapter: PLIVO });
    await one.open();
    one.calendar.events = [numberOnly(one.in(40)), invite(one.in(100), { uid: 'event-0002@example.com' })];
    await one.pass(6 * MINUTE);
    await expect.poll(async () => (await one.states()).map(([state]) => state)).toEqual(['scheduled', 'scheduled']);
    // One call: only the number is held; a meeting with a link does not take the call.
    await atOnce(one, 1);
    one.calendar.events = [
      ...one.calendar.events,
      numberOnly(one.in(200), { uid: 'event-0003@example.com' }),
      invite(one.in(300), { uid: 'event-0004@example.com' }),
    ];
    await one.pass(6 * MINUTE);
    const stateAt = async (minutes: number) =>
      (await one.withStore((meetings) => meetings.list(50))).find(
        ({ startsAt }) => Date.parse(startsAt) === one.in(minutes),
      )?.state;
    await expect.poll(async () => [await stateAt(200), await stateAt(300)]).toEqual(['held', 'scheduled']);
  });

  it('a killed service ends its old call by its id before it dials again: one meeting, one transcript', async () => {
    const one = await home();
    await one.addPhone();
    await one.set('meetings.stance', 'notes');
    await one.open();
    one.calendar.events = [numberOnly(one.in(10))];
    await one.pass(9.5 * MINUTE);
    await expect.poll(async () => (await one.states())[0]?.[0]).toBe('in_meeting');
    await phoneOf(one).hear('The first half of the example plan.');
    // Written half a second after it was said.
    await one.pass(1_000);
    const written = () =>
      one.withStore((_meetings, store) => store.all<{ text: string }>('select text from meeting_live_lines'));
    await expect
      .poll(async () => (await written()).map(({ text }) => text))
      .toContain('The first half of the example plan.');
    await kill(one);
    await one.open();
    await one.pass(MINUTE);
    await expect.poll(() => one.dial.joinCalls).toBe(2);
    expect(one.dial.calls).toEqual(['placed call-1', 'ended call-1', 'placed call-2']);
    // It held that call a moment ago.
    expect(one.dial.lastCall).toBe(true);
    await expect.poll(async () => (await one.states())[0]?.[0]).toBe('in_meeting');
    await phoneOf(one).hear('The second half of the example plan.');
    await one.quiet();
    phoneOf(one).signal('removed');
    await expect.poll(async () => (await one.states())[0]?.[0]).toBe('ended');
    await one.quiet();
    const kept = await one.withStore(async (_meetings, store) => ({
      calls: await store.all('select id from calls'),
      said: await store.all<{ text: string; speaker: string | null }>(
        "select text, speaker from call_turns where role = 'party' order by idx",
      ),
      ids: await store.all('select call_id from meeting_phone_calls'),
    }));
    expect(kept.calls).toHaveLength(1);
    // By phone nobody can say who spoke.
    expect(kept.said).toEqual([
      { text: 'The first half of the example plan.', speaker: null },
      { text: 'The second half of the example plan.', speaker: null },
    ]);
    expect(kept.ids).toEqual([]);
  });

  it('told to only listen, then killed: back on the phone it still only listens, with the call it held (PANT-4301)', async () => {
    const one = await home();
    await one.addPhone();
    Object.assign(one.dial.abilities, { reports_participants: false, labels_speakers: false });
    await one.set('meetings.stance', 'meeting');
    const service = await one.open();
    one.calendar.events = [numberOnly(one.in(10), { end: new Date(one.in(130)).toISOString() })];
    await one.pass(9.5 * MINUTE);
    await expect.poll(async () => (await one.states())[0]?.[0]).toBe('in_meeting');
    await phoneOf(one).hear('The first half of the example plan.');
    const id = await one.withStore(async (meetings) => (await meetings.list(1))[0]?.id);
    const quieter = await service.call('meetings.stance', { slug: SLUG, id, stance: 'notes', answer_to_name: 'off' });
    expect(quieter.body.data.changed).toBe(true);
    await one.pass(5_000);
    const marks = () =>
      one.withStore(async (_meetings, store) => ({
        run: await store.get('select listened from meeting_runs'),
        calls: await store.all('select call_id from meeting_phone_calls'),
      }));
    await expect.poll(marks).toEqual({ run: { listened: 1 }, calls: [{ call_id: 'call-1' }] });
    await kill(one);
    await one.open();
    await one.pass(MINUTE);
    await expect.poll(() => one.dial.joinCalls).toBe(2);
    expect(one.dial.calls).toEqual(['placed call-1', 'ended call-1', 'placed call-2']);
    expect(one.dial.lastCall).toBe(true);
    await expect.poll(async () => (await one.states())[0]?.[0]).toBe('in_meeting');
    const back = phoneOf(one);
    await back.hear('Example Studio, are you still with us?');
    expect(back.spoken).toHaveLength(1);
    expect(back.spoken[0]).toContain('I take notes');
    expect(await marks()).toEqual({ run: { listened: 1 }, calls: [{ call_id: 'call-2' }] });
    back.signal('removed');
    await expect.poll(async () => (await one.states())[0]?.[0]).toBe('ended');
    await expect.poll(async () => (await marks()).calls).toEqual([]);
  });

  for (const then of ['listen only', 'drop'] as const)
    it(`asked to leave, then ${then === 'drop' ? 'the line drops' : 'told to only listen'}: it leaves, keeps nothing said after its goodbye and does not dial again (PANT-4301)`, async () => {
      const one = await home();
      await one.addPhone();
      Object.assign(one.dial.abilities, { reports_participants: false, labels_speakers: false });
      await one.set('meetings.stance', 'meeting');
      const service = await one.open();
      one.calendar.events = [numberOnly(one.in(10), { end: new Date(one.in(130)).toISOString() })];
      await one.pass(9.5 * MINUTE);
      await expect.poll(async () => (await one.states())[0]?.[0]).toBe('in_meeting');
      await phoneOf(one).hear('Example Studio, please leave the meeting.');
      expect(phoneOf(one).spoken.at(-1)).toContain('Goodbye');
      if (then === 'listen only') {
        const id = await one.withStore(async (meetings) => (await meetings.list(1))[0]?.id);
        await service.call('meetings.stance', { slug: SLUG, id, stance: 'notes', answer_to_name: 'off' });
        await one.pass(3_000);
      }
      await phoneOf(one).hear('This is private now.');
      if (then === 'drop') phoneOf(one).signal('lost');
      await one.pass(MINUTE);
      await expect.poll(async () => (await one.states())[0]).toEqual(['ended', 'asked_to_leave']);
      expect(one.dial.joinCalls).toBe(1);
      const said = await one.withStore((_meetings, store) =>
        store.all<{ text: string }>("select text from call_turns where role = 'party'"),
      );
      expect(said).toEqual([{ text: 'Example Studio, please leave the meeting.' }]);
    });

  it('killed while it waited for a free line, it has held no call and takes the last one no more than before', async () => {
    const one = await home();
    await one.addPhone();
    await one.open();
    one.calendar.events = [numberOnly(one.in(10))];
    await one.pass(9.5 * MINUTE);
    await expect.poll(async () => (await one.states())[0]?.[0]).toBe('in_meeting');
    // As where no call was ever placed.
    await one.withStore((_meetings, store) => store.run('delete from meeting_phone_calls'));
    await kill(one);
    await one.open();
    await one.pass(MINUTE);
    await expect.poll(() => one.dial.joinCalls).toBe(2);
    expect(one.dial.lastCall).toBe(false);
  });

  it('back after a restart in a room where nobody is heard, it leaves after three minutes', async () => {
    const one = await home();
    await one.addPhone();
    // As a real phone line: nobody can be counted.
    Object.assign(one.dial.abilities, { reports_participants: false, labels_speakers: false });
    await one.set('meetings.stance', 'notes');
    await one.open();
    one.calendar.events = [numberOnly(one.in(10), { end: new Date(one.in(130)).toISOString() })];
    await one.pass(9.5 * MINUTE);
    await expect.poll(async () => (await one.states())[0]?.[0]).toBe('in_meeting');
    await phoneOf(one).hear('That was all of the example plan.');
    await one.pass(1_000);
    await kill(one);
    await one.open();
    await one.pass(MINUTE);
    await expect.poll(async () => (await one.states())[0]?.[0]).toBe('in_meeting');
    for (let i = 0; i < 4; i += 1) await one.pass(MINUTE);
    await expect.poll(async () => (await one.states())[0]).toEqual(['ended', 'silent']);
  });

  it('"take notes in my meetings" calls one only once that is allowed as well', async () => {
    const work: OwnCalendar = { name: 'Work', events: [], owned: true };
    const one = await home({ calendar: calendarDouble([], new Map([[WORK, work]])) });
    await one.addPhone();
    const service = await one.open();
    work.events = [
      numberOnly(one.in(60), {
        attendees: [{ address: 'someone@example.net' }],
        answer: 'accepted',
        private: false,
      }),
    ];
    await one.must(['meetings', 'yours', 'notes', SLUG, '--calendars', WORK], person);
    const sync = async () => {
      await one.pass(MINUTE);
      expect((await service.call('meetings.sync', { slug: SLUG })).status).toBe(200);
    };
    await sync();
    expect(await one.states()).toEqual([]);
    await one.set('meetings.dial_in.notes', 'true');
    await sync();
    expect(await one.states()).toEqual([['scheduled', 'your_meeting']]);
    await one.pass(58 * MINUTE);
    await expect.poll(() => one.dial.joinCalls).toBe(1);
    await expect.poll(() => phoneOf(one)?.spoken[0]).toContain('I take notes.');
  });
});
