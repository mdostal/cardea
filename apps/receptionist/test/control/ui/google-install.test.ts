// PANT-3661 (s29-google-one-sign-in): one Google client for the whole install, given once in the signed-in browser.
// Choosing Google then goes straight to Google's page; one consent reads and books for every receptionist chosen and
// the page names the account; with no client the page says once what is needed, with the exact return address; a
// refused return address is named with what to change; removing gives the grant up at Google and removes it for all.
// A fake Google answers the token, revoke, primary calendar, events and calendar addresses.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { secretKey } from '@cardea/conversation';
import type { FastifyInstance } from 'fastify';
import { expect, it } from 'vitest';
import { bookingGoogleDescriptor } from '../../../src/adapters/booking/google/index.js';
import { calendarGoogleDescriptor } from '../../../src/adapters/calendar/google/index.js';
import { GOOGLE_INSTALL, GOOGLE_REVOKE_URL, installGoogle } from '../../../src/adapters/calendar/google/install.js';
import {
  GOOGLE_CALENDAR_LIST_URL,
  GOOGLE_CALENDARS_CREATE_URL,
  GOOGLE_CALENDARS_URL,
  GOOGLE_CONCIERGE_SCOPE,
  GOOGLE_TOKEN_URL,
} from '../../../src/adapters/calendar/google/settings.js';
import { ADAPTERS } from '../../../src/adapters/index.js';
import { MEET_RIGHTS, MEET_TRANSCRIPTS } from '../../../src/adapters/meeting-transcript/google-meet/index.js';
import { createLocalSecretBackend } from '../../../src/adapters/secrets-local.js';
import { cliWiring } from '../../../src/cli/services.js';
import { GOOGLE_RETURN_ROUTE } from '../../../src/control/ui/google-consent.js';
import { GOOGLE_ROUTE } from '../../../src/control/ui/google-route.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { readSettings, receptionistSettings, writeSettings } from '../../../src/settings/service.js';
import { openReceptionistFile } from '../../../src/store/receptionist-store.js';
import type { Slug } from '../../../src/store/slug.js';
import { captureLogger } from '../../http/support.js';
import {
  exchange,
  FROM_GOOGLE,
  HOST,
  initialised,
  operatorTokenOf,
  pair,
  SAME_ORIGIN,
  signIn,
  uiServer,
} from './support.js';

const CLIENT_ID = '1234-sentinel.apps.googleusercontent.com';
const CLIENT_SECRET = 'google-test-secret-SENTINEL0CLIENT0SECRET0000';
const CODE = '4/SENTINEL0CODE0000000000000000000';
const REFRESH = '1//SENTINEL0REFRESH000000000000000';
const ACCESS = 'test-access-SENTINEL0ACCESS0000000000000000';
const ACCOUNT = 'concierge@example.com';
const MADE = 'cardea-0001@group.calendar.example.com';
const REMOTE = 'cardea.example.test:8752';

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

/** Google, as far as the install's sign-in goes. `revokeFails` makes the revoke address answer 500. */
function fakeGoogle(challenges: string[]) {
  const traded: URLSearchParams[] = [];
  const revoked: string[] = [];
  const made: string[] = [];
  // What it gives for the next code: the calendar's right, or the one for Google Meet.
  const state = { revokeFails: false, scope: GOOGLE_CONCIERGE_SCOPE, refresh: REFRESH };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === GOOGLE_REVOKE_URL && method === 'POST') {
      if (state.revokeFails) return json({ error: 'backend' }, 500);
      revoked.push(new URLSearchParams(String(init?.body)).get('token') ?? '');
      return json({});
    }
    if (url === GOOGLE_TOKEN_URL) {
      const form = new URLSearchParams(String(init?.body));
      if (form.get('client_id') !== CLIENT_ID || form.get('client_secret') !== CLIENT_SECRET)
        return json({ error: 'invalid_client' }, 401);
      const { scope } = state;
      if (form.get('grant_type') === 'refresh_token') {
        return form.get('refresh_token') === REFRESH && !revoked.includes(REFRESH)
          ? json({ access_token: ACCESS, expires_in: 3600, scope, token_type: 'Bearer' })
          : json({ error: 'invalid_grant' }, 400);
      }
      traded.push(form);
      const challenge = createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url');
      return form.get('code') === CODE && challenges.includes(challenge)
        ? json({ access_token: ACCESS, refresh_token: state.refresh, scope, expires_in: 3600, token_type: 'Bearer' })
        : json({ error: 'invalid_grant' }, 400);
    }
    if (new Headers(init?.headers).get('authorization') !== `Bearer ${ACCESS}`) return json({ error: {} }, 401);
    if (url === `${GOOGLE_CALENDAR_LIST_URL}/primary` && method === 'GET') return json({ id: ACCOUNT });
    if (url === GOOGLE_CALENDARS_CREATE_URL && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { summary: string };
      made.push(body.summary);
      return json({ id: MADE, summary: body.summary });
    }
    if (url.startsWith(GOOGLE_CALENDARS_URL) && method === 'GET') return json({ kind: 'calendar#events', items: [] });
    return json({ error: { code: 404 } }, 404);
  };
  return { fetch, traded, revoked, made, state };
}

async function setUp(env?: Record<string, string>) {
  const home = await initialised();
  const challenges: string[] = [];
  const google = fakeGoogle(challenges);
  const adapters = ADAPTERS.map((one) =>
    one.id === 'calendar.google'
      ? calendarGoogleDescriptor({ fetchImpl: google.fetch })
      : one.id === 'booking.google'
        ? bookingGoogleDescriptor({ fetchImpl: google.fetch })
        : one,
  );
  const { services } = cliWiring(process.env, { adapters });
  const { log, lines } = captureLogger();
  const app = uiServer(home, { log, fetch: google.fetch, services, ...(env === undefined ? {} : { env }) });
  const { token } = await signIn(app, home);
  const post = (payload: unknown, headers: Record<string, string> = SAME_ORIGIN, bearer = token) =>
    app.inject({
      method: 'POST',
      url: GOOGLE_ROUTE,
      headers: { ...headers, authorization: `Bearer ${bearer}` },
      payload: payload as object,
    });
  /** Google's consent address from a connect answer; its challenge is remembered as Google would. */
  const consentOf = (body: { consent_url: string }) => {
    const url = new URL(body.consent_url);
    challenges.push(url.searchParams.get('code_challenge') ?? '');
    return { url, state: url.searchParams.get('state') ?? '' };
  };
  const stored = (slug: string, adapterId: string, name: string) =>
    createLocalSecretBackend({ home, env: {} }).read(secretKey(slug, adapterId, name));
  return { home, app, token, post, consentOf, google, lines, stored };
}

const back = (app: FastifyInstance, query: Record<string, string>, host = HOST) =>
  app.inject({
    method: 'GET',
    url: `${GOOGLE_RETURN_ROUTE}?${new URLSearchParams(query)}`,
    headers: { host, ...FROM_GOOGLE },
  });

const remoteHeaders = { ...SAME_ORIGIN, host: REMOTE, origin: `http://${REMOTE}` };

async function adaptersOf(home: HomePath, slug: string) {
  const read = await receptionistSettings(home, slug as Slug);
  if (!read.ok) throw new Error('settings unreadable');
  return read.settings.document.adapters;
}

async function noSecretUnder(home: HomePath, texts: string[]) {
  for (const text of texts)
    for (const value of [CODE, REFRESH, ACCESS, CLIENT_SECRET]) expect(text).not.toContain(value);
  for (const entry of await readdir(home, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const text = await readFile(file, 'latin1');
    expect(text, file).not.toContain(CODE);
    expect(text, file).not.toContain(ACCESS);
  }
}

it('with no client the page says once what is needed, with the exact return address, and offers Cal.com', async () => {
  const { post } = await setUp();
  const shown = await post({});
  expect(shown.statusCode, shown.body).toBe(200);
  const view = shown.json();
  expect(view).toMatchObject({
    client: false,
    granted: false,
    may_change: true,
    ready: true,
    redirect_uri: `http://${HOST}${GOOGLE_RETURN_ROUTE}`,
    register: null,
    problem: null,
  });
  const steps = view.steps as { text: string; copy?: string | null }[];
  expect(steps).toHaveLength(4);
  // The setting Google's limit on an unverified client hangs on is named.
  expect(steps[1]?.text).toContain('In production');
  expect(steps[1]?.text).toContain('seven days');
  expect(steps[2]?.text).toContain('Desktop app');
  expect(view.quick).toContain('Cal.com');
  expect((await post({ connect: ['studio'] })).json().error.message).toContain('Give the Google client first');
});

it('on another address the steps ask for a Web application client with that exact return address', async () => {
  const { post } = await setUp({ CARDEA_UI_HOSTS: 'cardea.example.test' });
  const view = (await post({}, remoteHeaders)).json();
  const address = `http://${REMOTE}${GOOGLE_RETURN_ROUTE}`;
  expect(view.ready).toBe(false);
  expect(view.redirect_uri).toBe(address);
  const steps = view.steps as { text: string; copy?: string | null }[];
  expect(steps[2]?.text).toContain('Web application');
  expect(steps[2]?.text).toContain(address);
  expect(steps[2]?.copy).toBe(address);
});

it('one consent reads and books for every receptionist chosen, and the page names the account', async () => {
  const { home, app, post, consentOf, google, lines, stored } = await setUp();
  const bad = await post({ client_id: 'nope', client_secret: CLIENT_SECRET });
  expect(bad.statusCode).toBe(400);
  expect(bad.json().error.message).toContain('.apps.googleusercontent.com');

  const given = await post({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
  expect(given.statusCode, given.body).toBe(200);
  expect(given.json()).toMatchObject({ client: true, client_id: CLIENT_ID, granted: false, steps: [] });
  expect(
    await createLocalSecretBackend({ home, env: {} }).read(secretKey('_install', GOOGLE_INSTALL, 'CLIENT_SECRET')),
  ).toBe(CLIENT_SECRET);

  // Nothing to type: straight to Google's own page.
  const started = await post({ connect: ['studio', 'annex'] });
  expect(started.statusCode, started.body).toBe(200);
  const { url, state } = consentOf(started.json());
  expect(`${url.origin}${url.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
  expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
  expect(url.searchParams.get('scope')).toBe(GOOGLE_CONCIERGE_SCOPE);
  expect(url.searchParams.get('redirect_uri')).toBe(`http://${HOST}${GOOGLE_RETURN_ROUTE}`);

  const done = await back(app, { state, code: CODE, scope: GOOGLE_CONCIERGE_SCOPE });
  expect(done.statusCode, done.body).toBe(200);
  expect(done.body).toContain(`Google is connected with the Google account ${ACCOUNT}`);
  expect(done.body).toContain('studio, annex');
  expect(google.traded).toHaveLength(1);
  expect(google.made).toHaveLength(2);

  for (const slug of ['studio', 'annex']) {
    const adapters = await adaptersOf(home, slug);
    expect(adapters.calendar).toMatchObject({
      id: 'calendar.google',
      settings: expect.objectContaining({ clientId: CLIENT_ID }),
    });
    expect(adapters.booking).toMatchObject({
      id: 'booking.google',
      settings: expect.objectContaining({ clientId: CLIENT_ID, calendar: MADE }),
    });
    for (const adapterId of ['calendar.google', 'booking.google']) {
      expect(await stored(slug, adapterId, 'REFRESH_TOKEN')).toBe(REFRESH);
      expect(await stored(slug, adapterId, 'CLIENT_SECRET')).toBe(CLIENT_SECRET);
    }
  }
  const view = (await post({})).json();
  expect(view).toMatchObject({ granted: true, untrusted: { account: ACCOUNT } });
  expect(view.receptionists).toHaveLength(2);
  expect(view.receptionists).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ slug: 'studio', reading: true, booking: true }),
      expect.objectContaining({ slug: 'annex', reading: true, booking: true }),
    ]),
  );

  // Granted once: connecting again needs no consent and keeps each receptionist's calendar.
  const again = await post({ connect: ['studio'] });
  expect(again.statusCode, again.body).toBe(200);
  expect(again.json()).toMatchObject({ connected: ['studio'], failed: [], untrusted: { account: ACCOUNT } });
  expect(again.json().consent_url).toBeUndefined();
  expect(google.made).toHaveLength(2);
  expect(google.traded).toHaveLength(1);
  await noSecretUnder(home, [
    given.body,
    started.body,
    done.body,
    again.body,
    JSON.stringify(view),
    JSON.stringify(lines),
  ]);
});

it('a return address Google may refuse is named, with what to change', async () => {
  const { home, app, post, consentOf } = await setUp({ CARDEA_UI_HOSTS: 'cardea.example.test' });
  const address = `http://${REMOTE}${GOOGLE_RETURN_ROUTE}`;
  expect((await post({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET }, remoteHeaders)).statusCode).toBe(200);

  const refused = await post({ connect: ['studio'] }, remoteHeaders);
  expect(refused.statusCode).toBe(400);
  expect(refused.json().error.message).toContain(address);
  expect(refused.json().error.message).toContain('Authorised redirect URIs');

  const started = await post({ connect: ['studio'], registered: true }, remoteHeaders);
  expect(started.statusCode, started.body).toBe(200);
  const { url, state } = consentOf(started.json());
  expect(url.searchParams.get('redirect_uri')).toBe(address);
  // Google showed its own redirect_uri_mismatch and never sent the person back: the page says what to change.
  const waiting = (await post({}, remoteHeaders)).json();
  expect(waiting.problem).toContain('redirect_uri_mismatch');
  expect(waiting.problem).toContain(address);

  // Google sent the person back but would not trade the code for that address: the page names it too.
  const failed = await back(app, { state, code: 'not-the-code' }, REMOTE);
  expect(failed.statusCode).toBe(400);
  expect(failed.body).toContain(address);
  expect((await installGoogle(home)).granted).toBe(false);
});

it('removing gives the grant up at Google and removes it for every receptionist; a failed revoke changes nothing', async () => {
  const { home, app, post, consentOf, google, stored } = await setUp();
  await post({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
  const { state } = consentOf((await post({ connect: ['studio', 'annex'] })).json());
  expect((await back(app, { state, code: CODE })).statusCode).toBe(200);

  google.state.revokeFails = true;
  const kept = await post({ remove: true });
  expect(kept.statusCode).toBe(400);
  expect(kept.json().error.message).toContain('Nothing changed');
  expect((await adaptersOf(home, 'studio')).booking?.id).toBe('booking.google');
  expect((await installGoogle(home)).granted).toBe(true);

  google.state.revokeFails = false;
  const removed = await post({ remove: true });
  expect(removed.statusCode, removed.body).toBe(200);
  expect([...(removed.json().removed as string[])].sort()).toEqual(['annex', 'studio']);
  expect(google.revoked).toEqual([REFRESH]);
  for (const slug of ['studio', 'annex']) {
    const adapters = await adaptersOf(home, slug);
    expect(adapters.calendar?.id).not.toBe('calendar.google');
    expect(adapters.booking?.id).not.toBe('booking.google');
    for (const adapterId of ['calendar.google', 'booking.google']) {
      expect(await stored(slug, adapterId, 'REFRESH_TOKEN')).toBeUndefined();
      expect(await stored(slug, adapterId, 'CLIENT_SECRET')).toBeUndefined();
    }
  }
  // The client stays, so connecting again is one consent.
  expect(await installGoogle(home)).toMatchObject({ client: true, granted: false, account: null });
  expect((await post({})).json().receptionists).toEqual(
    expect.arrayContaining([expect.objectContaining({ slug: 'studio', reading: false, booking: false })]),
  );
});

it("reading Google Meet's transcripts is a right of its own: a no leaves the calendar, a yes adds it, and it goes alone", async () => {
  const { home, app, post, consentOf, google, stored, lines } = await setUp();
  const { client_id, client_secret } = { client_id: CLIENT_ID, client_secret: CLIENT_SECRET };
  await post({ client_id, client_secret });
  const calendar = consentOf((await post({ connect: ['studio', 'annex'] })).json());
  expect((await back(app, { state: calendar.state, code: CODE })).statusCode).toBe(200);
  expect((await post({})).json().transcripts).toMatchObject({ read: false, auto: false });

  const asked = consentOf((await post({ transcripts: ['studio'] })).json());
  expect(asked.url.searchParams.get('scope')).toBe(MEET_RIGHTS.read.scope);
  const refused = await back(app, { state: asked.state, error: 'access_denied' });
  expect(refused.statusCode).toBe(400);
  expect(refused.body).toContain('your calendar goes on as before');
  expect((await installGoogle(home)).granted).toBe(true);
  expect(await stored('_install', MEET_TRANSCRIPTS, 'READ_GRANT')).toBeUndefined();

  const MEET_GRANT = '1//SENTINEL0MEET0000000000000000000';
  Object.assign(google.state, { scope: MEET_RIGHTS.read.scope, refresh: MEET_GRANT });
  // One set up before that order had the way: nothing reads them there until it is put in, and the page says so.
  const file = await openReceptionistFile(home, 'annex' as Slug);
  const { document } = await readSettings(file.store);
  const { orders: _none, ...meetings } = document.meetings ?? {};
  await writeSettings(file.store, { ...document, meetings });
  await file.close();
  const again = consentOf((await post({ transcripts: ['studio', 'annex'] })).json());
  const done = await back(app, { state: again.state, code: CODE });
  expect(done.statusCode, done.body).toBe(200);
  expect(done.body).toContain('studio reads them after a meeting it could not hear');
  expect(done.body).toContain('One step is left for annex');
  expect(await stored('_install', MEET_TRANSCRIPTS, 'READ_GRANT')).toBe(MEET_GRANT);
  expect(await stored('studio', 'calendar.google', 'REFRESH_TOKEN')).toBe(REFRESH);
  const view = await post({});
  expect(view.json().transcripts).toMatchObject({ read: true, auto: false });
  expect(view.json().receptionists).toEqual(
    expect.arrayContaining([
      { slug: 'studio', reading: true, booking: true, transcripts: true, transcripts_in_order: true },
      { slug: 'annex', reading: true, booking: true, transcripts: true, transcripts_in_order: false },
    ]),
  );
  for (const text of [view.body, done.body, JSON.stringify(lines)]) expect(text).not.toContain(MEET_GRANT);

  Object.assign(google.state, { scope: MEET_RIGHTS.switch.scope });
  const auto = consentOf((await post({ transcripts_auto: true })).json());
  expect(auto.url.searchParams.get('scope')).toBe(MEET_RIGHTS.switch.scope);
  expect((await back(app, { state: auto.state, code: CODE })).statusCode).toBe(200);
  expect((await post({})).json().transcripts).toMatchObject({ read: true, auto: true });

  // A new secret of the same client counts for it too.
  await post({ client_id, client_secret: 'google-test-secret-SENTINEL0OTHER0SECRET00000' });
  expect(await stored('_install', MEET_TRANSCRIPTS, 'CLIENT_SECRET')).toBe(
    'google-test-secret-SENTINEL0OTHER0SECRET00000',
  );

  // Taking it away alone gives nothing up at Google, because that would end the calendar's right too.
  const { removed } = (await post({ transcripts_remove: true })).json();
  expect([...removed].sort()).toEqual(['annex', 'studio']);
  expect(google.revoked).toEqual([]);
  expect((await installGoogle(home)).granted).toBe(true);
  expect(await stored('_install', MEET_TRANSCRIPTS, 'READ_GRANT')).toBeUndefined();
});

it.each([
  ['Stop', { transcripts_remove: true }, true],
  ['Remove', { remove: true }, false],
  ['another client', { client_id: `5678-${CLIENT_ID}`, client_secret: CLIENT_SECRET }, false],
])('an answer of Google that comes after %s stores nothing, and says so', async (_name, change, calendarStays) => {
  const { home, app, post, consentOf, google, stored } = await setUp();
  await post({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
  const read = consentOf((await post({ transcripts: ['studio'] })).json());
  expect((await post(change)).statusCode).toBe(200);
  Object.assign(google.state, { scope: MEET_RIGHTS.read.scope });
  const late = await back(app, { state: read.state, code: CODE });
  expect(late.statusCode).toBe(400);
  expect(late.body).toContain('Nothing was stored');
  expect(late.body).not.toContain('Cardea may read');
  expect(await stored('_install', MEET_TRANSCRIPTS, 'READ_GRANT')).toBeUndefined();
  expect((await post({})).json().transcripts).toMatchObject({ read: false });

  // The same for the calendar's own consent, which "Stop reading transcripts" leaves alone.
  await post({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
  const calendar = consentOf((await post({ connect: ['studio'] })).json());
  expect((await post(change)).statusCode).toBe(200);
  Object.assign(google.state, { scope: GOOGLE_CONCIERGE_SCOPE });
  expect((await back(app, { state: calendar.state, code: CODE })).statusCode).toBe(calendarStays ? 200 : 400);
  expect((await installGoogle(home)).granted).toBe(calendarStays);
});

it('Google gives more than was asked for, or less: the page says that, and nothing is kept', async () => {
  const { app, post, consentOf, google, stored } = await setUp();
  await post({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
  for (const [scope, says] of [
    [`${MEET_RIGHTS.read.scope} ${MEET_RIGHTS.switch.scope}`, 'more rights than Cardea asked for'],
    [MEET_RIGHTS.switch.scope, 'did not give that right'],
  ]) {
    Object.assign(google.state, { scope });
    const { state } = consentOf((await post({ transcripts: ['studio'] })).json());
    const page = await back(app, { state, code: CODE });
    expect(page.statusCode).toBe(400);
    expect(page.body).toContain(says);
    expect(page.body).not.toContain('client secret');
    expect(await stored('_install', MEET_TRANSCRIPTS, 'READ_GRANT')).toBeUndefined();
  }
});

it('removing Google gives up the right on Google Meet as well', async () => {
  const { app, post, consentOf, google, stored } = await setUp();
  await post({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
  Object.assign(google.state, { scope: MEET_RIGHTS.read.scope, refresh: '1//SENTINEL0MEET0000000000000000000' });
  const { state } = consentOf((await post({ transcripts: ['annex'] })).json());
  expect((await back(app, { state, code: CODE })).statusCode).toBe(200);
  expect((await post({ remove: true })).json()).toEqual({ removed: ['annex'] });
  expect(google.revoked).toEqual(['1//SENTINEL0MEET0000000000000000000']);
  expect(await stored('_install', MEET_TRANSCRIPTS, 'READ_GRANT')).toBeUndefined();
});

it('only a session that reaches every receptionist gives the client or removes; no token has a form of it', async () => {
  const { home, app, post } = await setUp();
  expect((await post({}, SAME_ORIGIN, operatorTokenOf(home))).statusCode).toBe(403);
  expect((await post({}, { ...SAME_ORIGIN, origin: 'https://outside.invalid' })).statusCode).toBe(403);

  const { code } = await pair(home, '--receptionist', 'annex');
  const partial = (await exchange(app, { code })).json().token as string;
  expect((await post({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET }, SAME_ORIGIN, partial)).statusCode).toBe(
    403,
  );
  expect((await post({ remove: true }, SAME_ORIGIN, partial)).statusCode).toBe(403);
  for (const one of [{ transcripts: ['annex'] }, { transcripts_auto: true }, { transcripts_remove: true }])
    expect((await post(one, SAME_ORIGIN, partial)).statusCode).toBe(403);
  const view = (await post({}, SAME_ORIGIN, partial)).json();
  expect(view.may_change).toBe(false);
  expect((view.receptionists as { slug: string }[]).map((one) => one.slug)).toEqual(['annex']);

  await post({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET });
  expect((await post({ connect: ['studio'] }, SAME_ORIGIN, partial)).statusCode).toBe(403);
  expect((await post({ connect: ['nobody'] })).statusCode).toBe(403);
  expect((await post({ connect: ['annex'] }, SAME_ORIGIN, partial)).statusCode).toBe(200);
});

it('only a page load may come back from another site, and only to the return address', async () => {
  const { app } = await setUp();
  const get = (url: string, headers: Record<string, string>) =>
    app.inject({ method: 'GET', url, headers: { host: HOST, ...FROM_GOOGLE, ...headers } });
  expect((await get(`${GOOGLE_RETURN_ROUTE}?state=x`, {})).statusCode).toBe(400);
  expect((await get(`${GOOGLE_RETURN_ROUTE}?state=x`, { 'sec-fetch-dest': 'iframe' })).statusCode).toBe(403);
  expect((await get(`${GOOGLE_RETURN_ROUTE}?state=x`, { 'sec-fetch-mode': 'no-cors' })).statusCode).toBe(403);
  expect((await get('/api/v1/events', {})).statusCode).toBe(403);
});
