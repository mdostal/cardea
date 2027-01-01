// PANT-3414 (D110): a signed-in person chooses Google as the read calendar or the booking calendar in the browser.
// Approving the Settings change sends them to Google's consent page; Google sends them back to the operator
// listener, which trades the code for the grant with the PKCE verifier only it holds, stores it and, for booking with
// no calendar named, makes the receptionist's own calendar. Nobody types the grant. State is checked and single use;
// a refused or cancelled consent leaves the approval waiting; the code and tokens are in no answer, log line or audit
// row; an API token cannot start it. A fake Google answers the token, events and calendar addresses.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { secretKey } from '@cardea/conversation';
import type { FastifyInstance } from 'fastify';
import { expect, it } from 'vitest';
import { bookingGoogleDescriptor } from '../../../src/adapters/booking/google/index.js';
import { calendarGoogleDescriptor } from '../../../src/adapters/calendar/google/index.js';
import {
  GOOGLE_CALENDARS_CREATE_URL,
  GOOGLE_CALENDARS_URL,
  GOOGLE_CONCIERGE_SCOPE,
  GOOGLE_SCOPE,
  GOOGLE_TOKEN_URL,
} from '../../../src/adapters/calendar/google/settings.js';
import { ADAPTERS } from '../../../src/adapters/index.js';
import { createLocalSecretBackend } from '../../../src/adapters/secrets-local.js';
import { cliWiring } from '../../../src/cli/services.js';
import { createTerminalApprovals } from '../../../src/control/approvals/terminal.js';
import { GOOGLE_RETURN_ROUTE } from '../../../src/control/ui/google-consent.js';
import { KEY_ROUTE } from '../../../src/control/ui/person-route.js';
import type { HomePath } from '../../../src/home/resolve.js';
import { operations } from '../../../src/operations/index.js';
import { receptionistSettings } from '../../../src/settings/service.js';
import type { Slug } from '../../../src/store/slug.js';
import { captureLogger } from '../../http/support.js';
import { FROM_GOOGLE, HOST, initialised, operatorTokenOf, SAME_ORIGIN, signIn, uiServer } from './support.js';

const CLIENT_ID = '1234-sentinel.apps.googleusercontent.com';
const CLIENT_SECRET = 'google-test-secret-SENTINEL0CLIENT0SECRET0000';
const CODE = '4/SENTINEL0CODE0000000000000000000';
const REFRESH = '1//SENTINEL0REFRESH000000000000000';
const ACCESS = 'test-access-SENTINEL0ACCESS0000000000000000';
const MADE = 'cardea-studio-0001@group.calendar.example.com';

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

/**
 * Google: the token address gives the grant only for its own code with the verifier that matches a challenge it
 * was shown; the events address answers with that grant's access token; the calendars address makes a calendar.
 */
function fakeGoogle(challenges: () => string[], scope: string) {
  const traded: URLSearchParams[] = [];
  const made: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url === GOOGLE_TOKEN_URL) {
      const form = new URLSearchParams(String(init?.body));
      if (form.get('client_id') !== CLIENT_ID || form.get('client_secret') !== CLIENT_SECRET)
        return json({ error: 'invalid_client' }, 401);
      if (form.get('grant_type') === 'refresh_token') {
        return form.get('refresh_token') === REFRESH
          ? json({ access_token: ACCESS, expires_in: 3600, scope, token_type: 'Bearer' })
          : json({ error: 'invalid_grant' }, 400);
      }
      traded.push(form);
      const challenge = createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url');
      const good = form.get('code') === CODE && challenges().includes(challenge);
      return good
        ? json({ access_token: ACCESS, refresh_token: REFRESH, scope, expires_in: 3600, token_type: 'Bearer' })
        : json({ error: 'invalid_grant' }, 400);
    }
    const headers = new Headers(init?.headers);
    if (headers.get('authorization') !== `Bearer ${ACCESS}`) return json({ error: { code: 401 } }, 401);
    if (url === GOOGLE_CALENDARS_CREATE_URL && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { summary: string };
      made.push(body.summary);
      return json({ id: MADE, summary: body.summary });
    }
    if (url.startsWith(GOOGLE_CALENDARS_URL) && method === 'GET') return json({ kind: 'calendar#events', items: [] });
    return json({ error: { code: 404 } }, 404);
  };
  return { fetch, traded, made };
}

const approvalPoster =
  (app: FastifyInstance, token: string) =>
  (payload: unknown, headers: Record<string, string> = SAME_ORIGIN) =>
    app.inject({
      method: 'POST',
      url: '/api/v1/ui/approval',
      headers: { ...headers, authorization: `Bearer ${token}` },
      payload: payload as object,
    });

const back = (app: FastifyInstance, query: Record<string, string>, host = HOST) =>
  app.inject({
    method: 'GET',
    url: `${GOOGLE_RETURN_ROUTE}?${new URLSearchParams(query)}`,
    headers: { host, ...FROM_GOOGLE },
  });

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out.push(join(entry.parentPath, entry.name));
  }
  return out;
}

const READ_CHANGE = {
  slug: 'studio',
  capability: 'calendar',
  adapter: 'calendar.google',
  'calendar.google.clientId': CLIENT_ID,
  'calendar.google.calendar': 'primary',
};
const BOOKING_CHANGE = {
  slug: 'studio',
  capability: 'booking',
  adapter: 'booking.google',
  'booking.google.clientId': CLIENT_ID,
};

async function setUp(kind: 'calendar' | 'booking', input: Record<string, unknown>, scope?: string) {
  const home = await initialised();
  const challenges: string[] = [];
  const google = fakeGoogle(() => challenges, scope ?? (kind === 'booking' ? GOOGLE_CONCIERGE_SCOPE : GOOGLE_SCOPE));
  // This build's adapters, with Google's two calendars talking to the fake.
  const adapters = ADAPTERS.map((one) =>
    one.id === 'calendar.google'
      ? calendarGoogleDescriptor({ fetchImpl: google.fetch })
      : one.id === 'booking.google'
        ? bookingGoogleDescriptor({ fetchImpl: google.fetch })
        : one,
  );
  const { services } = cliWiring(process.env, { adapters });
  const { log, lines } = captureLogger();
  const app = uiServer(home, { log, fetch: google.fetch, services });
  const { token } = await signIn(app, home);
  const port = createTerminalApprovals({ home, ops: operations, services });
  const pending = await port.request({
    operation: 'settings.wizard',
    input,
    summary: `Reconfigure the ${kind} capability of studio.`,
    surface: 'mcp',
  });
  const approval = approvalPoster(app, token);
  const keys = { [`${kind}.google.CLIENT_SECRET`]: CLIENT_SECRET };
  /** Approves with the typed client secret; returns Google's consent address and remembers its challenge. */
  const consent = async () => {
    const started = await approval({ id: pending.id, decision: 'approve', keys });
    expect(started.statusCode, started.body).toBe(200);
    const url = new URL(started.json().consent_url as string);
    challenges.push(url.searchParams.get('code_challenge') ?? '');
    return { url, state: url.searchParams.get('state') ?? '', body: started.body };
  };
  const stored = (name: string) =>
    createLocalSecretBackend({ home, env: {} }).read(secretKey('studio', `${kind}.google`, name));
  return { home, app, token, port, pending, approval, keys, consent, google, lines, stored };
}

async function noSecretUnder(home: HomePath, texts: string[]) {
  for (const text of texts)
    for (const value of [CODE, REFRESH, ACCESS, CLIENT_SECRET]) expect(text).not.toContain(value);
  for (const file of await filesUnder(home)) {
    const text = await readFile(file, 'latin1');
    expect(text, file).not.toContain(CODE);
    expect(text, file).not.toContain(ACCESS);
  }
}

it('choosing Google as the read calendar in the browser takes the grant from Google, not from a box', async () => {
  const { home, app, port, pending, approval, consent, google, lines, stored } = await setUp('calendar', READ_CHANGE);

  const shown = await approval({ id: pending.id, decision: 'show' });
  expect(shown.statusCode, shown.body).toBe(200);
  expect(shown.json()).toMatchObject({
    terminal_only: false,
    google_consent: { ready: true, redirect_uri: `http://${HOST}${GOOGLE_RETURN_ROUTE}`, register: null },
  });
  expect(shown.json().google_consent.purpose).toContain('read your calendar events');
  // The client secret is asked; the permission is not a box anybody fills.
  expect((shown.json().keys as { name: string }[]).map((one) => one.name)).toEqual(['calendar.google.CLIENT_SECRET']);

  const { url, state, body: started } = await consent();
  expect(`${url.origin}${url.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
  expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
  expect(url.searchParams.get('scope')).toBe(GOOGLE_SCOPE);
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  expect((await port.list()).map((one) => one.id)).toContain(pending.id);

  const done = await back(app, { state, code: CODE, scope: GOOGLE_SCOPE });
  expect(done.statusCode, done.body).toBe(200);
  expect(done.body).toContain('The calendar is connected');
  expect(done.headers['content-security-policy']).toContain("default-src 'none'");
  expect(google.traded).toHaveLength(1);
  expect(google.traded[0]?.get('redirect_uri')).toBe(`http://${HOST}${GOOGLE_RETURN_ROUTE}`);

  expect(await stored('REFRESH_TOKEN')).toBe(REFRESH);
  expect(await stored('CLIENT_SECRET')).toBe(CLIENT_SECRET);
  expect((await port.list()).map((one) => one.id)).not.toContain(pending.id);
  const read = await receptionistSettings(home, 'studio' as Slug);
  expect(read.ok && read.settings.document.adapters.calendar).toMatchObject({
    id: 'calendar.google',
    settings: expect.objectContaining({ clientId: CLIENT_ID }),
  });

  // The same answer twice is refused: state is used once.
  const again = await back(app, { state, code: CODE });
  expect(again.statusCode).toBe(400);
  expect(google.traded).toHaveLength(1);
  await noSecretUnder(home, [shown.body, started, done.body, again.body, JSON.stringify(lines)]);
});

it('choosing Google for booking takes the grant and makes the receptionist its own calendar', async () => {
  const { home, app, token, port, pending, approval, consent, google, lines, stored } = await setUp(
    'booking',
    BOOKING_CHANGE,
  );

  const shown = await approval({ id: pending.id, decision: 'show' });
  expect(shown.statusCode, shown.body).toBe(200);
  expect(shown.json().google_consent).toMatchObject({ ready: true, register: null });
  expect(shown.json().google_consent.purpose).toContain('manage its calendars');
  expect((shown.json().keys as { name: string }[]).map((one) => one.name)).toEqual(['booking.google.CLIENT_SECRET']);

  const { url, state, body: started } = await consent();
  expect(url.searchParams.get('scope')).toBe(GOOGLE_CONCIERGE_SCOPE);
  const done = await back(app, { state, code: CODE, scope: GOOGLE_CONCIERGE_SCOPE });
  expect(done.statusCode, done.body).toBe(200);
  expect(done.body).toContain('Booking on Google Calendar is set up');
  expect(google.made).toHaveLength(1);

  expect(await stored('REFRESH_TOKEN')).toBe(REFRESH);
  expect(await stored('CLIENT_SECRET')).toBe(CLIENT_SECRET);
  expect((await port.list()).map((one) => one.id)).not.toContain(pending.id);
  const read = await receptionistSettings(home, 'studio' as Slug);
  expect(read.ok && read.settings.document.adapters.booking).toMatchObject({
    id: 'booking.google',
    settings: expect.objectContaining({ clientId: CLIENT_ID, calendar: MADE }),
  });
  // The receptionist's key form asks for the client secret only: the permission is never a box to fill.
  const form = await app.inject({
    method: 'POST',
    url: KEY_ROUTE,
    headers: { ...SAME_ORIGIN, authorization: `Bearer ${token}` },
    payload: { receptionist: 'studio', adapter: 'booking.google' },
  });
  expect(form.statusCode, form.body).toBe(200);
  expect((form.json().keys as { name: string }[]).map((one) => one.name)).toEqual(['CLIENT_SECRET']);
  await noSecretUnder(home, [shown.body, started, done.body, JSON.stringify(lines)]);
});

it('a refused or cancelled consent says so plainly and can be tried again', async () => {
  const { app, port, pending, consent, google, stored } = await setUp('booking', BOOKING_CHANGE);

  const first = await consent();
  const refused = await back(app, { state: first.state, error: 'access_denied' });
  expect(refused.statusCode).toBe(400);
  expect(refused.body).toContain('Booking on Google Calendar was not set up');
  expect(refused.body).toContain('did not allow it, or you cancelled');
  expect(refused.body).toContain('href="/ui/"');
  expect(google.traded).toHaveLength(0);
  expect(google.made).toHaveLength(0);
  expect((await port.list()).map((one) => one.id)).toContain(pending.id);
  expect(await stored('REFRESH_TOKEN')).toBeUndefined();

  const second = await consent();
  expect(second.state).not.toBe(first.state);
  const done = await back(app, { state: second.state, code: CODE });
  expect(done.statusCode, done.body).toBe(200);
  expect(await stored('REFRESH_TOKEN')).toBe(REFRESH);
});

it('a wrong state, another Host or a narrower permission stores nothing', async () => {
  const narrow = 'https://www.googleapis.com/auth/calendar.readonly';
  const { app, port, pending, consent, google, stored } = await setUp('booking', BOOKING_CHANGE, narrow);

  expect((await back(app, { state: 'x'.repeat(43), code: CODE })).body).toContain('was not waiting for this answer');

  const { state } = await consent();
  expect((await back(app, { state, code: CODE }, 'localhost:8752')).statusCode).toBe(400);
  expect(google.traded).toHaveLength(0);
  expect((await back(app, { state, code: CODE })).statusCode).toBe(400);

  const short = await back(app, { state: (await consent()).state, code: CODE });
  expect(short.statusCode).toBe(400);
  expect(short.body).toContain('did not give the permission to manage calendars');
  expect(google.made).toHaveLength(0);
  expect(await stored('REFRESH_TOKEN')).toBeUndefined();
  expect((await port.list()).map((one) => one.id)).toContain(pending.id);
});

it('only the signed-in browser starts it, nobody hands in the grant, and another address says what to register', async () => {
  const { home, app, token, pending, approval, keys } = await setUp('calendar', READ_CHANGE);

  const operator = approvalPoster(app, operatorTokenOf(home));
  expect((await operator({ id: pending.id, decision: 'approve', keys })).statusCode).toBe(403);
  const injected = await approval({
    id: pending.id,
    decision: 'approve',
    keys: { ...keys, 'calendar.google.REFRESH_TOKEN': REFRESH },
  });
  expect(injected.statusCode).toBe(400);
  expect((await approval({ id: pending.id, decision: 'approve' })).json().error.message).toContain('Client secret');

  // The grant box is gone from the receptionist's key form too.
  const named = 'cardea.example.test:8752';
  const remote = uiServer(home, { env: { CARDEA_UI_HOSTS: 'cardea.example.test' } });
  const { token: remoteToken } = await signIn(remote, home);
  const headers = { ...SAME_ORIGIN, host: named, origin: `http://${named}` };
  const remotePost = approvalPoster(remote, remoteToken);
  const shown = await remotePost({ id: pending.id, decision: 'show' }, headers);
  const view = shown.json().google_consent as { ready: boolean; register: string; terminal: string };
  expect(view.ready).toBe(false);
  expect(view.register).toContain(`http://${named}${GOOGLE_RETURN_ROUTE}`);
  expect(view.terminal).toBe('cardea settings wizard studio calendar');
  const refused = await remotePost({ id: pending.id, decision: 'approve', keys }, headers);
  expect(refused.statusCode).toBe(400);
  // The page's words name the page, never a command; the command stays in `terminal`, shown closed (PANT-3649).
  expect(refused.json().error.message).toContain(
    'Or open Cardea at http://127.0.0.1 on the computer it runs on and approve it there.',
  );
  expect(refused.json().error.message).not.toContain('cardea ');
  const registered = await remotePost({ id: pending.id, decision: 'approve', keys, registered: true }, headers);
  expect(registered.statusCode, registered.body).toBe(200);
  expect(token).not.toBe(remoteToken);
});

it('a change that names no usable client id is refused in plain words', async () => {
  const { pending, approval, keys } = await setUp('booking', { ...BOOKING_CHANGE, 'booking.google.clientId': 'nope' });
  const refused = await approval({ id: pending.id, decision: 'approve', keys });
  expect(refused.statusCode).toBe(400);
  expect(refused.json().error.message).toContain('.apps.googleusercontent.com');
});
