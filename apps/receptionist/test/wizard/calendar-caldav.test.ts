// J3.53: the wizard asks for the account, shows the calendars the server has, stores the one chosen, and
// from then on only that calendar and only the window is asked for.
import { afterEach, expect, it } from 'vitest';
import { CALENDAR_CALDAV_ID } from '../../src/adapters/calendar/caldav/index.js';
import { CALENDAR_CHOICE_FIELD, type CalendarReader } from '../../src/contracts/calendar.js';
import { caldavAccount, caldavPath, type FakeCaldavAccount } from '../support/fake-calendar.js';
import {
  CALENDAR_WIZARD,
  type CalendarRig,
  caldavField,
  caldavReplies,
  calendarRig,
  DESK,
  SLUG,
} from './calendar-support.js';
import { secretsEnv, snapshot } from './setup-support.js';

const ACCOUNT: FakeCaldavAccount = {
  username: 'desk',
  password: 'example-app-password',
  calendars: [
    { id: 'private', name: 'Private' },
    { id: 'team', name: 'Team' },
    { id: 'shared', name: 'Team' },
    { id: 'tasks', name: 'Tasks', component: 'VTODO' },
  ],
};

let rig: CalendarRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

const typed = (server: string, calendar: string) => caldavReplies({ ...ACCOUNT, server, calendar });

it('one chosen calendar, one window', async () => {
  rig = await calendarRig();
  const { setup, server } = rig;
  server.setBehavior(caldavAccount(ACCOUNT));
  const origin = new URL('/', server.url).href;

  const run = await rig.atTerminal(CALENDAR_WIZARD, typed(origin, '3. Team'));
  expect(run.err).toBe('');
  expect(run.prompter.asked).toEqual([
    'adapters.calendar',
    caldavField('server'),
    caldavField('USERNAME'),
    caldavField('PASSWORD'),
    'meetings.join',
    'meetings.select',
    'meetings.invite_address',
    'meetings.hearing',
    'meetings.opening_line',
    CALENDAR_CHOICE_FIELD,
  ]);
  // The list was read, and the calendar chosen from it read once, before anything was stored.
  expect(rig.secretsAtRead.length).toBeGreaterThan(1);
  expect(rig.secretsAtRead.join('')).not.toContain(ACCOUNT.password);

  const stored = await setup.settings(SLUG);
  expect((stored.adapters as Record<string, unknown>).calendar).toEqual({
    id: CALENDAR_CALDAV_ID,
    settings: { server: origin, allowPrivate: true },
  });
  expect(stored.meetings).toMatchObject({ invite_address: DESK });
  expect(secretsEnv(setup.home)).toContain(caldavPath(ACCOUNT, 'shared'));
  const findings = await setup.mechanism.doctor(setup.home);
  expect(findings.filter((f) => f.adapter === CALENDAR_CALDAV_ID).map((f) => f.level)).toEqual(['ok']);

  // A later read, by the adapter as the service has it: one request, for that calendar and the window.
  server.resetCount();
  const runtime = setup.mechanism.open(setup.home);
  try {
    const opened = await runtime.resolver.get(SLUG, 'calendar');
    if (!opened.ok) throw new Error(opened.reason);
    const calendar = opened.instance as CalendarReader;
    await calendar.list(
      { from: '2026-12-14T09:00:00.000Z', to: '2026-12-21T09:00:00.000Z' },
      AbortSignal.timeout(5_000),
    );
  } finally {
    await runtime.close();
  }
  expect(server.requests.map(({ method, path }) => [method, path])).toEqual([
    ['REPORT', caldavPath(ACCOUNT, 'shared')],
  ]);
  expect(server.requests[0]?.body).toMatch(/time-range\s+start="20261214T090000Z"\s+end="20261221T090000Z"/);
});

it('what cannot be used changes nothing', async () => {
  rig = await calendarRig();
  const { setup, server } = rig;
  server.setBehavior(caldavAccount(ACCOUNT));
  const origin = new URL('/', server.url).href;
  const before = snapshot(setup.home);

  // The address is private, and the person does not say yes to it: the server is not asked anything.
  const declined = await rig.atTerminal(CALENDAR_WIZARD, typed(origin, '1. Private'), [true, false]);
  expect(declined.err).toMatch(/private or loopback host.*Nothing was changed/);
  expect(server.requestCount).toBe(0);

  // A wrong password, and an account without a calendar that holds events.
  const wrong = await rig.atTerminal(CALENDAR_WIZARD, {
    ...typed(origin, '1. Private'),
    [caldavField('PASSWORD')]: 'another-password',
  });
  expect(wrong.err).toMatch(/could not be listed: Calendar server refused the account.*Nothing was changed/);
  server.setBehavior(caldavAccount({ ...ACCOUNT, calendars: ACCOUNT.calendars.slice(3) }));
  const none = await rig.atTerminal(CALENDAR_WIZARD, typed(origin, '1. Private'));
  expect(none.err).toMatch(/no calendar that holds events.*Nothing was changed/);

  expect(snapshot(setup.home)).toEqual(before);
});
