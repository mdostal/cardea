// J3.60: the permission is given on the operator's machine, for reading events and nothing wider.
import { createHash } from 'node:crypto';
import { connect } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { GOOGLE_AUTHORIZE_URL, GOOGLE_SCOPE } from '../../src/adapters/calendar/google/index.js';
import type { CalendarReader } from '../../src/contracts/calendar.js';
import { CLIENT_ID, googleEvent } from '../support/fake-google-calendar.js';
import { SLUG } from './calendar-support.js';
import { type GoogleRig, googleRig } from './google-support.js';
import { secretsEnv, snapshot } from './setup-support.js';

let rig: GoogleRig | undefined;
afterEach(async () => {
  await rig?.close();
  rig = undefined;
});

/** True when nothing listens on `port` of this machine's `host`. */
const closed = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host, port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(true));
  });

describe('the grant', { timeout: 60_000 }, () => {
  it("grant on the operator's machine, read-only", async () => {
    rig = await googleRig();
    const ports: number[] = [];
    let replied: Response | undefined;
    const run = await rig.setUp(async (address, google) => {
      const back = new URL(new URL(address).searchParams.get('redirect_uri') ?? '');
      ports.push(Number(back.port));
      // Loopback only: this machine's other loopback address, where a listener on all would answer, has none.
      expect(await closed('127.0.0.2', Number(back.port))).toBe(true);
      replied = await google.sayYes(address);
    });
    expect(run.err).toBe('');
    expect(run.code).toBe(0);

    // What the browser is asked for.
    const address = new URL(run.address ?? '');
    expect(address.origin + address.pathname).toBe(GOOGLE_AUTHORIZE_URL);
    const asked = Object.fromEntries(address.searchParams);
    expect(asked).toMatchObject({ client_id: CLIENT_ID, response_type: 'code', code_challenge_method: 'S256' });
    expect(asked.scope).toBe(GOOGLE_SCOPE);
    expect(asked.scope).toBe('https://www.googleapis.com/auth/calendar.events.readonly');
    expect(asked.redirect_uri).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(asked.state?.length).toBeGreaterThanOrEqual(32);
    const exchange = new URLSearchParams(rig.google.server.requests[0]?.body);
    const verifier = exchange.get('code_verifier') ?? '';
    expect(verifier).toMatch(/^[\w.~-]{43,128}$/);
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(asked.code_challenge);
    expect(run.address).not.toContain(verifier);

    // One answer, a plain page, and nobody listens any more.
    expect(replied?.status).toBe(200);
    expect(replied?.headers.get('content-security-policy')).toBe("default-src 'none'");
    expect(await replied?.text()).not.toContain('example-code');
    expect(await closed('127.0.0.1', ports[0] ?? 0)).toBe(true);

    // The permission was used once before anything was stored, and is what the service reads with.
    expect(rig.google.granted).toEqual(['authorization_code', 'refresh_token']);
    expect(secretsEnv(rig.setup.home)).toContain(rig.google.refreshToken);
    rig.google.items = [googleEvent('event-0001@example.com', '2026-12-15T10:00:00Z')];
    const runtime = rig.setup.mechanism.open(rig.setup.home);
    try {
      const opened = await runtime.resolver.get(SLUG, 'calendar');
      if (!opened.ok) throw new Error(opened.reason);
      const window = { from: '2026-12-14T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' };
      const read = await (opened.instance as CalendarReader).list(window, AbortSignal.timeout(5_000));
      expect(read.events).toHaveLength(1);
    } finally {
      await runtime.close();
    }

    // Another run has another port, state and verifier.
    const again = await rig.setUp(async (shown, google) => google.sayYes(shown));
    expect(again.code).toBe(0);
    const second = new URL(again.address ?? '').searchParams;
    expect(second.get('state')).not.toBe(asked.state);
    expect(second.get('code_challenge')).not.toBe(asked.code_challenge);
  });

  it('a reply that is not the answer to this request is refused, and changes nothing', async () => {
    rig = await googleRig();
    const before = snapshot(rig.setup.home);
    const replies: [Record<string, string>, RegExp][] = [
      [{ state: 'another-state' }, /does not belong to this request/],
      [{ state: '' }, /does not belong to this request/],
      [{ code: '', error: 'access_denied' }, /not given in the browser/],
    ];
    for (const [change, said] of replies) {
      let status = 0;
      let port = 0;
      const run = await rig.setUp(async (address, google) => {
        port = Number(new URL(new URL(address).searchParams.get('redirect_uri') ?? '').port);
        status = (await google.sayYes(address, change)).status;
      });
      expect(run.code).toBe(1);
      expect(run.err).toMatch(said);
      expect(status).toBe(400);
      expect(await closed('127.0.0.1', port)).toBe(true);
    }
    // No code was traded in, so none of these reached the provider.
    expect(rig.google.server.requestCount).toBe(0);

    // A page that calls this machine by another name does not speak for the person.
    const named = await rig.setUp(async (address) => {
      const asked = new URL(address).searchParams;
      const { port } = new URL(asked.get('redirect_uri') ?? '');
      await new Promise<void>((resolve) => {
        const socket = connect({ host: '127.0.0.1', port: Number(port) }, () =>
          socket.end(`GET /?code=x&state=${asked.get('state')} HTTP/1.1\r\nHost: evil.example\r\n\r\n`),
        );
        socket.resume().once('close', () => resolve());
      });
    });
    expect(named.err).toMatch(/does not belong to this request/);
    expect(snapshot(rig.setup.home)).toEqual(before);
  });

  it('a permission without reading events, or nobody in the browser, sets nothing up', async () => {
    rig = await googleRig(300);
    const before = snapshot(rig.setup.home);
    rig.google.scope = 'openid';
    const less = await rig.setUp(async (address, google) => google.sayYes(address));
    expect(less.err).toMatch(/permission to read events was left out/);
    const late = await rig.setUp(async () => undefined);
    expect(late.err).toMatch(/nobody answered/);
    expect(snapshot(rig.setup.home)).toEqual(before);
  });
});
