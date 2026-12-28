// PANT-3072 (D41): a calendar chosen in the browser setup, over the real operator listener with a
// signed-in browser session. Each calendar adapter becomes the new receptionist plus one pending
// approval; what it signs in with is in no answer, log or setting until `cardea approve` at the
// terminal, and `cardea refuse` leaves none of it behind.
import { readFileSync } from 'node:fs';
import { afterEach, expect, it } from 'vitest';
import { CALENDAR_CALCOM_ID } from '../../src/adapters/calendar/calcom/settings.js';
import { CALENDAR_CALDAV_ID } from '../../src/adapters/calendar/caldav/settings.js';
import { CALENDAR_CALENDLY_ID, CALENDLY_TOKEN_SECRET } from '../../src/adapters/calendar/calendly/settings.js';
import { CALENDAR_ICS_FEED_ID } from '../../src/adapters/calendar/ics-feed/index.js';
import { secretsPath } from '../../src/home/token.js';
import { type SignedInBrowser, signInBrowser } from '../support/browser-session.js';
import { type FakeCalendarServer, startFakeCalendarServer } from '../support/fake-calendar.js';
import { type LivePhone, livePhone } from '../support/live-phone.js';

// Placeholders only: no real calendar, account or key.
const FEED_HOST = 'https://calendar.example.test';
const FEED_LINK = `${FEED_HOST}/private/feed.ics`;
const DESK = 'desk@example.com';

/** Each calendar the browser may choose, with what it signs in with (all of it held) and its plain answers. */
const CALENDARS = [
  { slug: 'feed-desk', adapter: CALENDAR_ICS_FEED_ID, held: { FEED_URL: FEED_LINK }, plain: {} },
  { slug: 'calcom-desk', adapter: CALENDAR_CALCOM_ID, held: { API_KEY: 'cal-key-PLACEHOLDER-0001' }, plain: {} },
  {
    slug: 'calendly-desk',
    adapter: CALENDAR_CALENDLY_ID,
    held: { [CALENDLY_TOKEN_SECRET]: 'calendly-token-PLACEHOLDER-0002' },
    plain: {},
  },
  {
    slug: 'caldav-desk',
    adapter: CALENDAR_CALDAV_ID,
    held: { USERNAME: 'caldav-user-PLACEHOLDER', PASSWORD: 'caldav-pass-PLACEHOLDER-0003' },
    plain: { server: 'https://caldav.example.test/' },
  },
] as const;

const HELD_VALUES = CALENDARS.flatMap(({ held }) => Object.values(held));

let phone: LivePhone | undefined;
let server: FakeCalendarServer | undefined;
afterEach(async () => {
  await phone?.close();
  await server?.close();
  phone = undefined;
  server = undefined;
});

function body({ slug, adapter, held, plain }: (typeof CALENDARS)[number]): Record<string, unknown> {
  const own = (values: Record<string, string>) =>
    Object.fromEntries(Object.entries(values).map(([name, value]) => [`${adapter}.${name}`, value]));
  return {
    slug,
    brand: `Desk ${slug}`,
    blurb: 'A desk.',
    'recording.audio_default': false,
    'adapters.calendar': adapter,
    'meetings.invite_address': DESK,
    // Invitations ask about the character too; the browser leaves importing one to the terminal.
    'character.mode': 'none',
    ...own(plain),
    ...own(held),
  };
}

const pending = async (browser: SignedInBrowser) =>
  (await browser.call('approvals.list')).body.data.approvals as { id: string; operation: string; summary: string }[];

/** The calendar adapter the receptionist's settings name, `null` for none. */
const calendarOf = async (browser: SignedInBrowser, slug: string) =>
  (
    (await browser.call('settings.show', { slug })).body.data.adapters as {
      capability: string;
      adapter: string | null;
    }[]
  ).find((row) => row.capability === 'calendar')?.adapter ?? null;

it('every calendar chosen in the browser becomes the receptionist plus one pending approval, its sign-in held', async () => {
  server = await startFakeCalendarServer();
  const fake = server;
  phone = await livePhone({
    calendarFetch: (input, init) => fake.fetchImpl(String(input).replace(FEED_HOST, fake.url), init),
  });
  const p = phone;
  const browser = await signInBrowser(p);

  const approvalOf: Record<string, string> = {};
  for (const calendar of CALENDARS) {
    const added = await browser.confirmed('receptionist.add', body(calendar));
    expect(added.status, `${calendar.adapter}: ${JSON.stringify(added.body)}`).toBe(200);
    expect(added.body.data.slug).toBe(calendar.slug);
    expect(typeof added.body.data.calendar_approval, calendar.adapter).toBe('string');
    approvalOf[calendar.slug] = added.body.data.calendar_approval;
    for (const value of Object.values(calendar.held)) expect(JSON.stringify(added.body)).not.toContain(value);
    // Nothing of the calendar is in use yet.
    expect(await calendarOf(browser, calendar.slug), calendar.adapter).toBeNull();
  }

  const waiting = await pending(browser);
  expect(waiting.map((approval) => [approval.id, approval.operation]).sort()).toEqual(
    Object.values(approvalOf)
      .map((id) => [id, 'settings.wizard'])
      .sort(),
  );
  const seen = () =>
    [JSON.stringify(waiting), p.h.printed(), p.h.logged(), readFileSync(secretsPath(p.h.home), 'utf8')].join('\n');
  for (const value of HELD_VALUES) expect(seen()).not.toContain(value);

  // Approved at the terminal, the feed is in use and its link is in the receptionist's secrets.
  const approved = await p.h.run(['approve', approvalOf['feed-desk'] ?? ''], {
    isTerminal: true,
    ask: async (question: string) => /Type "([A-Z0-9]+)" to apply this change/.exec(question)?.[1] ?? '',
  });
  expect(approved.exitCode, approved.err).toBe(0);
  expect(await calendarOf(browser, 'feed-desk')).toBe(CALENDAR_ICS_FEED_ID);
  expect(readFileSync(secretsPath(p.h.home), 'utf8')).toContain(FEED_LINK);

  // Refused at the terminal, the CalDAV account leaves nothing behind.
  const refused = await p.h.run(['refuse', approvalOf['caldav-desk'] ?? ''], {
    isTerminal: true,
    ask: async () => 'refuse',
  });
  expect(refused.exitCode, refused.err).toBe(0);
  expect(await calendarOf(browser, 'caldav-desk')).toBeNull();
  // Only the approved link is in the secrets; what the others sign in with is held or gone.
  const secrets = readFileSync(secretsPath(p.h.home), 'utf8');
  for (const value of HELD_VALUES.filter((value) => value !== FEED_LINK)) expect(secrets).not.toContain(value);
  expect((await pending(browser)).map((approval) => approval.id).sort()).toEqual(
    [approvalOf['calcom-desk'], approvalOf['calendly-desk']].sort(),
  );
  // And no answer the browser gets repeats any of it.
  for (const name of ['receptionist.list', 'approvals.list'] as const) {
    const text = JSON.stringify((await browser.call(name)).body);
    for (const value of HELD_VALUES) expect(text, name).not.toContain(value);
  }
  expect(p.h.outbound).toEqual([]);
});

// PANT-3649: the browser is told the Calendar page and button, not a terminal command.
it('a calendar left without its sign-in still makes the receptionist, and is connected later on the Calendar page', async () => {
  phone = await livePhone();
  const browser = await signInBrowser(phone);
  const added = await browser.confirmed('receptionist.add', {
    ...body(CALENDARS[1]),
    [`${CALENDAR_CALCOM_ID}.API_KEY`]: '',
  });
  expect(added.status, JSON.stringify(added.body)).toBe(200);
  expect(added.body.data.calendar_approval).toBeUndefined();
  expect(added.body.data.calendar_notes).toEqual([
    expect.stringContaining('Connect it later on the Calendar page with Connect a calendar.'),
  ]);
  expect(added.body.data.calendar_notes.join(' ')).not.toContain('cardea ');
  expect(await calendarOf(browser, 'calcom-desk')).toBeNull();
  expect(await pending(browser)).toEqual([]);
});
