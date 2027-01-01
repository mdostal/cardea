// PANT-3413 (D110): a signed-in person approves "Connect Gmail" in the browser. They type the client id and secret,
// are sent to Google's consent page, and Google sends them back to the operator listener, which trades the code
// for the grant with the PKCE verifier only it holds. State is checked and single use; a refused or cancelled
// consent leaves the approval waiting; the code and tokens are in no answer, log line or audit row; an API token
// cannot start it. A fake Google answers the token address.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { secretKey } from '@cardea/conversation';
import type { FastifyInstance } from 'fastify';
import { expect, it } from 'vitest';
import { GOOGLE_TOKEN_URL } from '../../../src/adapters/calendar/google/settings.js';
import { createLocalSecretBackend } from '../../../src/adapters/secrets-local.js';
import { cliServices } from '../../../src/cli/services.js';
import { createTerminalApprovals } from '../../../src/control/approvals/terminal.js';
import { GOOGLE_RETURN_ROUTE } from '../../../src/control/ui/google-consent.js';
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
const SCOPES = 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose';

/** Google's token address: it gives the grant only for its own code with the verifier that matches the challenge. */
function fakeGoogle(challenges: () => string[], scope = SCOPES) {
  const asked: URLSearchParams[] = [];
  const fetch: typeof globalThis.fetch = async (url, init) => {
    expect(String(url)).toBe(GOOGLE_TOKEN_URL);
    const form = new URLSearchParams(String(init?.body));
    asked.push(form);
    const verifier = form.get('code_verifier') ?? '';
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const good =
      form.get('code') === CODE &&
      form.get('client_id') === CLIENT_ID &&
      form.get('client_secret') === CLIENT_SECRET &&
      challenges().includes(challenge);
    return new Response(
      JSON.stringify(
        good
          ? { access_token: ACCESS, refresh_token: REFRESH, scope, expires_in: 3600, token_type: 'Bearer' }
          : { error: 'invalid_grant' },
      ),
      { status: good ? 200 : 400, headers: { 'content-type': 'application/json' } },
    );
  };
  return { fetch, asked };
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

async function setUp(scope?: string) {
  const home = await initialised();
  const challenges: string[] = [];
  const google = fakeGoogle(() => challenges, scope);
  const { log, lines } = captureLogger();
  const app = uiServer(home, { log, fetch: google.fetch });
  const { token } = await signIn(app, home);
  const port = createTerminalApprovals({ home, ops: operations, services: cliServices() });
  const pending = await port.request({
    operation: 'channels.connect',
    input: {
      slug: 'studio',
      adapter: 'channel.gmail',
      settings: { operator: 'Sam Operator', organisation: 'Example Studio' },
    },
    summary: 'Connect Gmail to studio.',
    surface: 'mcp',
  });
  const approval = approvalPoster(app, token);
  /** Approves with the typed keys; returns Google's consent address and remembers its challenge. */
  const consent = async () => {
    const started = await approval({
      id: pending.id,
      decision: 'approve',
      keys: { GMAIL_CLIENT_ID: CLIENT_ID, CLIENT_SECRET },
    });
    expect(started.statusCode, started.body).toBe(200);
    const url = new URL(started.json().consent_url as string);
    challenges.push(url.searchParams.get('code_challenge') ?? '');
    return { url, body: started.body };
  };
  return { home, app, token, port, pending, approval, consent, google, lines };
}

const stored = (home: HomePath, name: string) =>
  createLocalSecretBackend({ home, env: {} }).read(secretKey('studio', 'channel.gmail', name));

it('a signed-in person connects Gmail through Google in the same browser; nothing secret leaks', async () => {
  const { home, app, port, pending, approval, consent, google, lines } = await setUp();

  const shown = await approval({ id: pending.id, decision: 'show' });
  expect(shown.statusCode, shown.body).toBe(200);
  expect(shown.json()).toMatchObject({
    terminal_only: false,
    google_consent: { ready: true, redirect_uri: `http://${HOST}${GOOGLE_RETURN_ROUTE}`, register: null },
  });

  const { url, body: started } = await consent();
  expect(`${url.origin}${url.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
  expect(url.searchParams.get('client_id')).toBe(CLIENT_ID);
  expect(url.searchParams.get('redirect_uri')).toBe(`http://${HOST}${GOOGLE_RETURN_ROUTE}`);
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  expect(url.searchParams.get('scope')).toBe(SCOPES);
  expect(started).not.toContain(CLIENT_SECRET);
  // Still waiting until Google's answer comes back.
  expect((await port.list()).map((one) => one.id)).toContain(pending.id);

  const state = url.searchParams.get('state') ?? '';
  expect(state.length).toBeGreaterThanOrEqual(43);
  const done = await back(app, { state, code: CODE, scope: SCOPES });
  expect(done.statusCode, done.body).toBe(200);
  expect(done.headers['content-security-policy']).toContain("default-src 'none'");
  expect(done.headers['cache-control']).toBe('no-store');
  expect(done.headers['referrer-policy']).toBe('no-referrer');
  expect(done.body).toContain('Gmail is connected');

  // PKCE: the verifier went to Google with the code, and only there.
  expect(google.asked).toHaveLength(1);
  expect(google.asked[0]?.get('code_verifier')?.length).toBeGreaterThanOrEqual(43);
  expect(google.asked[0]?.get('redirect_uri')).toBe(`http://${HOST}${GOOGLE_RETURN_ROUTE}`);

  expect(await stored(home, 'GMAIL_GRANT')).toBe(REFRESH);
  expect(await stored(home, 'CLIENT_SECRET')).toBe(CLIENT_SECRET);
  expect((await port.list()).map((one) => one.id)).not.toContain(pending.id);
  // The typed client id became the connection's setting.
  const read = await receptionistSettings(home, 'studio' as Slug);
  expect(read.ok && read.settings.document.channels).toEqual([
    expect.objectContaining({ id: 'channel.gmail', settings: expect.objectContaining({ client_id: CLIENT_ID }) }),
  ]);

  // The same answer twice is refused: state is used once.
  const again = await back(app, { state, code: CODE });
  expect(again.statusCode).toBe(400);
  expect(google.asked).toHaveLength(1);

  for (const text of [shown.body, started, done.body, again.body, JSON.stringify(lines)]) {
    for (const value of [CODE, REFRESH, ACCESS, CLIENT_SECRET]) expect(text).not.toContain(value);
  }
  // Nothing under the home holds the code or the access token; the refresh token only in the secret store.
  for (const file of await filesUnder(home)) {
    const text = await readFile(file, 'latin1');
    expect(text, file).not.toContain(CODE);
    expect(text, file).not.toContain(ACCESS);
  }
});

it('a refused or cancelled consent says so plainly and can be tried again', async () => {
  const { home, app, port, pending, consent, google } = await setUp();

  const first = await consent();
  const refused = await back(app, { state: first.url.searchParams.get('state') ?? '', error: 'access_denied' });
  expect(refused.statusCode).toBe(400);
  expect(refused.body).toContain('did not allow it, or you cancelled');
  expect(refused.body).toContain('href="/ui/"');
  expect(google.asked).toHaveLength(0);
  expect((await port.list()).map((one) => one.id)).toContain(pending.id);
  expect(await stored(home, 'GMAIL_GRANT')).toBeUndefined();

  // Tried again: a new state; the old one is gone.
  const second = await consent();
  expect(second.url.searchParams.get('state')).not.toBe(first.url.searchParams.get('state'));
  const done = await back(app, { state: second.url.searchParams.get('state') ?? '', code: CODE });
  expect(done.statusCode, done.body).toBe(200);
  expect(await stored(home, 'GMAIL_GRANT')).toBe(REFRESH);
});

it('a wrong state, another Host or a missing permission connects nothing', async () => {
  const narrow = 'https://www.googleapis.com/auth/gmail.readonly';
  const { home, app, port, pending, consent, google } = await setUp(narrow);

  const unknown = await back(app, { state: 'x'.repeat(43), code: CODE });
  expect(unknown.statusCode).toBe(400);
  expect(unknown.body).toContain('was not waiting for this answer');

  // Right state, wrong Host: the attempt ends; Google is not asked.
  const { url } = await consent();
  const state = url.searchParams.get('state') ?? '';
  expect((await back(app, { state, code: CODE }, 'localhost:8752')).statusCode).toBe(400);
  expect(google.asked).toHaveLength(0);
  expect((await back(app, { state, code: CODE })).statusCode).toBe(400);

  // Google gave reading only: refused, and the approval waits to be tried again.
  const narrowGrant = await consent();
  const short = await back(app, { state: narrowGrant.url.searchParams.get('state') ?? '', code: CODE });
  expect(short.statusCode).toBe(400);
  expect(short.body).toContain('did not give both permissions');
  expect(await stored(home, 'GMAIL_GRANT')).toBeUndefined();
  expect((await port.list()).map((one) => one.id)).toContain(pending.id);
  expect(short.body).not.toContain(CODE);
});

it('only the signed-in browser starts it; from another address the page says what to register', async () => {
  const { home, app, token, pending, approval } = await setUp();
  const keys = { GMAIL_CLIENT_ID: CLIENT_ID, CLIENT_SECRET };

  // An API token (the operator's) is refused; so is another origin.
  const operator = approvalPoster(app, operatorTokenOf(home));
  expect((await operator({ id: pending.id, decision: 'approve', keys })).statusCode).toBe(403);
  expect(
    (await approval({ id: pending.id, decision: 'approve', keys }, { ...SAME_ORIGIN, origin: 'https://x.invalid' }))
      .statusCode,
  ).toBe(403);
  // The grant itself is never a key the page or an agent may hand in.
  const injected = await approval({ id: pending.id, decision: 'approve', keys: { ...keys, GMAIL_GRANT: REFRESH } });
  expect(injected.statusCode).toBe(400);
  // A bad client id is refused in plain words.
  const badId = await approval({ id: pending.id, decision: 'approve', keys: { ...keys, GMAIL_CLIENT_ID: 'nope' } });
  expect(badId.json().error.message).toContain('.apps.googleusercontent.com');

  // From a name other than 127.0.0.1, the page names the exact address to register, or the terminal command.
  const named = 'cardea.example.test:8752';
  const remote = uiServer(home, { env: { CARDEA_UI_HOSTS: 'cardea.example.test' } });
  const { token: remoteToken } = await signIn(remote, home);
  const headers = { ...SAME_ORIGIN, host: named, origin: `http://${named}` };
  const remotePost = approvalPoster(remote, remoteToken);
  const shown = await remotePost({ id: pending.id, decision: 'show' }, headers);
  expect(shown.statusCode, shown.body).toBe(200);
  const view = shown.json().google_consent as { ready: boolean; register: string; terminal: string };
  expect(view.ready).toBe(false);
  expect(view.register).toContain(`http://${named}${GOOGLE_RETURN_ROUTE}`);
  expect(view.terminal).toBe(`cardea approve ${pending.id}`);
  const refused = await remotePost({ id: pending.id, decision: 'approve', keys }, headers);
  expect(refused.statusCode).toBe(400);
  // The page's words name the page, never a command; the command stays in `terminal`, shown closed (PANT-3649).
  expect(refused.json().error.message).toContain(
    'Or open Cardea at http://127.0.0.1 on the computer it runs on and approve it there.',
  );
  expect(refused.json().error.message).not.toContain('cardea ');
  const registered = await remotePost({ id: pending.id, decision: 'approve', keys, registered: true }, headers);
  expect(registered.statusCode, registered.body).toBe(200);
  expect(new URL(registered.json().consent_url).searchParams.get('redirect_uri')).toBe(
    `http://${named}${GOOGLE_RETURN_ROUTE}`,
  );
  expect(token).not.toBe(remoteToken);
});
