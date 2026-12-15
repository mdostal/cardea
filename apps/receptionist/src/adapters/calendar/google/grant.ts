// The permission to read a calendar, obtained on the operator's machine (J3.60, J3.64, D45).
//
// The person opens one address, says yes, and their browser brings the answer back to a listener on this
// machine: loopback only, a port of the system's choice, one request and it is gone. What comes back is
// a code that is worth nothing without the verifier kept here (PKCE), and a reply without this
// request's `state` is refused. Only the terminal wizard starts this.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Secret } from '@cardea/conversation';
import { CalendarGrantError } from '../../../contracts/calendar.js';
import { GOOGLE_AUTHORIZE_URL, GOOGLE_SCOPE } from './settings.js';
import { askForToken, type GoogleLimits } from './tokens.js';

/** Long enough to create a client id on the way, short enough that a forgotten listener goes. */
export const GRANT_WAIT_MS = 10 * 60_000;

export interface GrantSeams {
  /** Test seam: how long the listener waits. */
  waitMs?: number;
}

const page = (text: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Cardea</title></head><body><p>${text}</p></body></html>`;

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'",
  connection: 'close',
} as const;

const same = (given: string, expected: string): boolean =>
  given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));

/**
 * Listens for one request and returns its code. `ready` gets the port once it listens. Whatever the
 * request is, it is the only one: a wrong one ends the attempt, and the wizard can be run again.
 */
function oneReply(
  state: string,
  ready: (port: number) => void,
  waitMs: number,
  signal: AbortSignal,
): Promise<{ code: string; redirectUri: string }> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    let timer: NodeJS.Timeout | undefined;
    const close = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', late);
      server.close();
      server.closeIdleConnections();
    };
    const fail = (error: Error) => {
      close();
      reject(error);
    };
    const late = () => {
      fail(new CalendarGrantError('too_late'));
      server.closeAllConnections();
    };

    server.once('request', (request, response) => {
      const { port } = server.address() as AddressInfo;
      const asked = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
      const code = asked.searchParams.get('code');
      // The `Host` is ours, so no name that was pointed at this machine speaks for the person.
      const ours =
        request.method === 'GET' &&
        request.headers.host === `127.0.0.1:${port}` &&
        same(asked.searchParams.get('state') ?? '', state);
      const good = ours && code !== null && code !== '';
      response.writeHead(good ? 200 : 400, HEADERS);
      response.end(
        page(
          good
            ? 'Cardea has the answer. Go back to the terminal and close this page.'
            : 'Cardea did not get the permission. Go back to the terminal.',
        ),
      );
      if (good) {
        close();
        resolve({ code, redirectUri: `http://127.0.0.1:${port}` });
      } else fail(new CalendarGrantError(ours ? 'refused' : 'wrong_reply'));
    });
    server.once('error', () => fail(new CalendarGrantError('no_listener')));
    if (signal.aborted) return late();
    signal.addEventListener('abort', late, { once: true });
    server.listen(0, '127.0.0.1', () => {
      timer = setTimeout(late, waitMs);
      ready((server.address() as AddressInfo).port);
    });
  });
}

export async function requestGrant(
  opts: {
    scopes?: readonly string[];
    clientId: string;
    clientSecret: Secret;
    limits: GoogleLimits;
    show: (address: string, port: number) => void;
    signal: AbortSignal;
  } & GrantSeams,
): Promise<Secret> {
  const scopes = opts.scopes ?? [GOOGLE_SCOPE];
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  const { code, redirectUri } = await oneReply(
    state,
    (port) => {
      const address = new URL(GOOGLE_AUTHORIZE_URL);
      address.search = new URLSearchParams({
        client_id: opts.clientId,
        redirect_uri: `http://127.0.0.1:${port}`,
        response_type: 'code',
        scope: scopes.join(' '),
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        // Reading goes on while nobody is there, and a second grant gives a token as the first did.
        access_type: 'offline',
        prompt: 'consent',
      }).toString();
      opts.show(address.href, port);
    },
    opts.waitMs ?? GRANT_WAIT_MS,
    opts.signal,
  );

  const answer = await askForToken(
    {
      client_id: opts.clientId,
      client_secret: opts.clientSecret.reveal(),
      code,
      code_verifier: verifier,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    },
    opts.limits,
    opts.signal,
  );
  // The person can leave the box of a permission unticked; the answer says what was given.
  const given = (answer.scope ?? scopes.join(' ')).split(' ');
  if (
    scopes.some((scope) => !given.includes(scope)) ||
    (opts.scopes && given.some((scope) => !scopes.includes(scope))) ||
    answer.refresh_token === undefined
  )
    throw new CalendarGrantError('not_enough');
  return Secret.of(answer.refresh_token);
}
