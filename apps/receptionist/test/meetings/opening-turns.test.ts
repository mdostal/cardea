// PANT-4927: the receptionist's own opening in a meeting, said while it waits for the room and tells it that it takes
// notes, is in the call's transcript, in the order it was said. Words heard before the greeting are the guest's own
// opening since PANT-4924 (`docs/meeting-welcome.md`), so they are not tested here.
// Scripted joiner, invented names, no network.
import { afterEach, expect, it } from 'vitest';
import {
  ARRIVAL_SETTLE_MS,
  EXPECTING_PAUSE_MS,
  EXPECTING_SETTLE_MS,
  EXPECTING_SILENCE_LINE,
} from '../../src/meetings/welcome.js';
import { invite } from '../support/calendar-double.js';
import { type CalendarHome, calendarHome } from './service-rig.js';
import { MINUTE } from './store-rig.js';

let h: CalendarHome | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

interface TurnRow {
  idx: number;
  role: string;
  text: string;
}

it('keeps the welcome lines it said as the first turns of the transcript', async () => {
  const home = await calendarHome();
  h = home;
  let guests = 0;
  const join = home.link.join;
  home.link.join = async (req) => {
    const result = await join(req);
    if (result.state === 'joined' && result.media.kind === 'text') result.media.guests = () => guests;
    return result;
  };
  await home.open();
  home.calendar.events = [invite(home.in(10))];
  await home.pass(6 * MINUTE);
  await home.pass(3.5 * MINUTE);
  await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
  guests = 1;
  home.media().signal('participant_joined');
  // The first guest into an empty room gets the arrival settle before anything is said (PANT-4924).
  for (let waited = 0; waited <= ARRIVAL_SETTLE_MS + 1_000 && home.media().spoken.length === 0; waited += 250) {
    home.clock.elapse(250);
    await home.quiet();
  }
  await expect.poll(() => home.media().spoken.length).toBeGreaterThan(0);
  const welcome = home.media().spoken[0] as string;
  home.media().hear('No, it is just me.', 'Avery Example');
  home.clock.elapse(3_000);
  await home.quiet();
  home.media().hear('I would like to talk about the example plan.', 'Avery Example');
  home.clock.elapse(3_000);
  await home.quiet();
  await home.media().close();
  await home.quiet();

  const read = () =>
    home.withStore((_meetings, store) =>
      store.all<TurnRow>('select idx, role, text, at_ms from call_turns order by call_id, idx'),
    );
  await expect.poll(async () => (await read()).length).toBeGreaterThan(0);
  const turns = await read();
  // The welcome, the answer to its question and what it asked then, before the first turn.
  expect(turns.slice(0, 4).map(({ role, text }) => [role, text])).toEqual([
    ['assistant', welcome],
    ['party', 'No, it is just me.'],
    ['assistant', home.media().spoken[1]],
    ['party', 'I would like to talk about the example plan.'],
  ]);
  // Said once, kept once.
  expect(turns.filter((turn) => turn.text === welcome)).toHaveLength(1);
});

it('keeps what it says when the room stays quiet after its question', async () => {
  const home = await calendarHome();
  h = home;
  let guests = 0;
  const join = home.link.join;
  home.link.join = async (req) => {
    const result = await join(req);
    if (result.state === 'joined' && result.media.kind === 'text') result.media.guests = () => guests;
    return result;
  };
  await home.open();
  home.calendar.events = [invite(home.in(10))];
  await home.pass(6 * MINUTE);
  await home.pass(3.5 * MINUTE);
  await expect.poll(async () => (await home.states())[0]?.[0]).toBe('in_meeting');
  guests = 1;
  home.media().signal('participant_joined');
  for (let waited = 0; waited <= ARRIVAL_SETTLE_MS + 1_000 && home.media().spoken.length === 0; waited += 250) {
    home.clock.elapse(250);
    await home.quiet();
  }
  await expect.poll(() => home.media().spoken.length).toBeGreaterThan(0);
  home.clock.elapse(EXPECTING_SETTLE_MS + EXPECTING_PAUSE_MS + 1_000);
  await home.quiet();
  await expect.poll(() => home.media().spoken.length).toBeGreaterThan(2);
  const spoken = home.media().spoken.slice(0, 3) as string[];
  expect(spoken[1]).toBe(EXPECTING_SILENCE_LINE);
  await home.media().close();
  await home.quiet();

  const read = () =>
    home.withStore((_meetings, store) =>
      store.all<TurnRow>('select idx, role, text, at_ms from call_turns order by call_id, idx'),
    );
  await expect.poll(async () => (await read()).length).toBeGreaterThan(2);
  const turns = await read();
  expect(turns.slice(0, 3).map(({ role, text }) => [role, text])).toEqual(spoken.map((text) => ['assistant', text]));
});
