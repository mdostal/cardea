// PANT-3608: a signed-in person connects Cal.com or Calendly in the browser, start to end: the key is tried, the
// account's own event types, hours and next free times come back, and only the last press stores anything, for one
// receptionist or several. Nobody else can, a wrong key says so in plain words, and the key is in no answer or log.
import { secretKey } from '@cardea/conversation';
import type { FastifyInstance } from 'fastify';
import { expect, it } from 'vitest';
import { createLocalSecretBackend } from '../../../src/adapters/secrets-local.js';
import { cliWiring } from '../../../src/cli/services.js';
import { BOOKING_ROUTE } from '../../../src/control/ui/booking-route.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { bookingOf } from '../../../src/settings/schema.js';
import { receptionistSettings } from '../../../src/settings/service.js';
import type { Slug } from '../../../src/store/slug.js';
import { captureLogger } from '../../http/support.js';
import { bookingAccounts, CALCOM_KEY, CALENDLY_TOKEN } from '../../support/booking-accounts.js';
import { exchange, initialised, operatorTokenOf, pair, SAME_ORIGIN, signIn, uiServer } from './support.js';

const poster =
  (app: FastifyInstance) =>
  (bearer: string, payload: object, origin: string = SAME_ORIGIN.origin) =>
    app.inject({
      method: 'POST',
      url: BOOKING_ROUTE,
      headers: { ...SAME_ORIGIN, origin, authorization: `Bearer ${bearer}` },
      payload,
    });

async function started() {
  const home = await initialised();
  const accounts = bookingAccounts();
  const { log, lines } = captureLogger();
  const { services } = cliWiring({ ...process.env, CARDEA_HOME: home }, { adapters: accounts.adapters });
  let now = Date.now();
  const app = uiServer(home, { log, services, clock: () => now });
  const { token } = await signIn(app, home);
  const later = (ms: number) => {
    now += ms;
  };
  return { home, app, post: poster(app), token, asked: accounts.asked, lines, later };
}

const chosen = async (home: HomePath, slug: string) => {
  const read = await receptionistSettings(home, slug as Slug);
  if (!read.ok) throw new Error('no settings');
  return { adapter: read.settings.document.adapters.booking, booking: bookingOf(read.settings.document) };
};
const keyIn = (home: HomePath, slug: string, adapter: string, name: string) =>
  createLocalSecretBackend({ home, env: {} }).read(secretKey(slug, adapter, name));

it('Cal.com: tries the key, shows the account, and connects two receptionists with one press', async () => {
  const { home, post, token, lines, asked } = await started();
  const about = { receptionist: 'studio' };
  const first = await post(token, about);
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json()).toMatchObject({ connected: null, accounts: [] });
  expect(first.json().providers.map((one: { title: string }) => one.title)).toEqual(['Cal.com', 'Calendly']);

  const wrong = await post(token, { ...about, provider: 'calcom', key: 'calcom-test-key-not_this_one' });
  expect(wrong.statusCode).toBe(400);
  expect(wrong.json().error.message).toMatch(/Cal\.com did not accept that key/);

  asked.length = 0;
  const tried = await post(token, { ...about, provider: 'calcom', key: CALCOM_KEY });
  expect(tried.statusCode, tried.body).toBe(200);
  expect(tried.json()).toMatchObject({
    provider: 'calcom',
    time_zone: 'America/Chicago',
    untrusted: {
      events: [
        { id: '101', title: 'Intro call', minutes: 30, page: 'https://book.example.com/intro' },
        { id: '102', title: 'Deep dive', minutes: 60, page: null },
      ],
      hours: [{ from: '10:00', to: '16:30' }],
    },
  });
  // The key alone listed nothing, so the account was asked by its own name.
  expect(asked.filter((one) => one.includes('/v2/event-types'))).toEqual([
    'GET api.cal.com/v2/event-types',
    'GET api.cal.com/v2/event-types?username=riley',
  ]);
  expect((await chosen(home, 'studio')).adapter ?? null).toBeNull();

  const pick = { ...about, tried: tried.json().tried, event: '101', time_zone: 'America/Chicago' };
  const times = await post(token, pick);
  expect(times.statusCode, times.body).toBe(200);
  expect(times.json().times).toHaveLength(6);
  expect((await post(token, { ...pick, event: '999' })).json().error.message).toMatch(/Choose an event type/);
  expect((await chosen(home, 'studio')).adapter ?? null).toBeNull();

  const done = await post(token, { ...pick, connect: true, also: ['annex'] });
  expect(done.statusCode, done.body).toBe(200);
  expect(done.json()).toEqual({ connected: ['studio', 'annex'] });
  for (const slug of ['studio', 'annex']) {
    const { adapter, booking } = await chosen(home, slug);
    expect(adapter).toMatchObject({ id: 'booking.calcom' });
    expect(booking).toMatchObject({ event_type: '101', time_zone: 'America/Chicago', mode: 'hold' });
    expect(await keyIn(home, slug, 'booking.calcom', 'API_KEY')).toBe(CALCOM_KEY);
  }
  // It was used up: the same choice cannot be sent again.
  expect((await post(token, { ...pick, connect: true })).statusCode).toBe(400);

  const again = await post(token, about);
  expect(again.json()).toMatchObject({
    connected: { provider: 'calcom', title: 'Cal.com', event: '101' },
    accounts: [
      { receptionist: 'studio', provider: 'calcom' },
      { receptionist: 'annex', provider: 'calcom' },
    ],
  });
  for (const text of [first, wrong, tried, times, done, again].map((one) => one.body).concat(JSON.stringify(lines))) {
    expect(text).not.toContain(CALCOM_KEY);
  }
});

it('Calendly: connects, and its event is changed later without the token', async () => {
  const { home, post, token } = await started();
  const about = { receptionist: 'studio' };
  const tried = (await post(token, { ...about, provider: 'calendly', key: CALENDLY_TOKEN, paid_plan: true })).json();
  expect(tried).toMatchObject({ provider: 'calendly', time_zone: 'America/New_York' });
  const event = tried.untrusted.events[0].id;
  const pick = { ...about, tried: tried.tried, event, time_zone: 'America/New_York' };
  expect((await post(token, pick)).json().times).toHaveLength(6);
  expect((await post(token, { ...pick, connect: true })).json()).toEqual({ connected: ['studio'] });
  const { adapter, booking } = await chosen(home, 'studio');
  expect(adapter).toMatchObject({ id: 'booking.calendly', settings: { plan: 'paid' } });
  expect(booking.event_type).toBe(event);

  const same = (await post(token, { receptionist: 'annex', same_as: 'studio' })).json();
  expect(same.untrusted.events).toHaveLength(1);
  const next = { receptionist: 'annex', tried: same.tried, event, time_zone: 'Europe/Paris', connect: true };
  expect((await post(token, next)).json()).toEqual({ connected: ['annex'] });
  expect((await chosen(home, 'annex')).booking.time_zone).toBe('Europe/Paris');
});

it('only the signed-in person, for what they reach, while the page is fresh', async () => {
  const { home, app, post, token, later } = await started();
  const give = { receptionist: 'studio', provider: 'calcom', key: CALCOM_KEY };
  expect((await post(operatorTokenOf(home), give)).statusCode).toBe(403);
  expect((await post(token, give, 'https://outside.invalid')).statusCode).toBe(403);
  const { code } = await pair(home, '--receptionist', 'annex');
  const other = (await exchange(app, { code })).json().token as string;
  expect((await post(other, give)).statusCode).toBe(403);

  const { tried } = (await post(token, give)).json();
  const connect = { receptionist: 'studio', tried, event: '101', time_zone: 'UTC', connect: true };
  // Another session cannot use what this one tried, and a session for one receptionist connects no other.
  expect((await post(other, { ...connect, receptionist: 'annex' })).statusCode).toBe(400);
  const mine = (await post(other, { ...give, receptionist: 'annex' })).json().tried;
  expect((await post(other, { ...connect, receptionist: 'annex', tried: mine, also: ['studio'] })).statusCode).toBe(
    403,
  );
  expect((await post(token, { ...connect, time_zone: 'Nowhere/Land' })).statusCode).toBe(400);
  later(11 * 60_000);
  const late = await post(token, connect);
  expect(late.statusCode).toBe(400);
  expect((await chosen(home, 'studio')).adapter ?? null).toBeNull();
});
