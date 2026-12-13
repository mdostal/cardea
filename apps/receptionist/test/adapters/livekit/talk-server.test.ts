// S1.105: the talk page's server. A talk link works once, for its own
// receptionist, for ten minutes, and only when Host and Origin are loopback;
// every refusal has the same fixed body.
import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  REFUSED_BODY,
  startTalkServer,
  TALK_TOKEN_TTL_MS,
  type TalkServer,
  talkAssets,
} from '../../../src/adapters/voice-runtime/livekit/talk-server.js';

interface Reply {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

function get(port: number, path: string, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method: 'GET', headers: { host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const pathOf = (url: string) => {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
};

let server: TalkServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe('livekit talk server', () => {
  it('one-time token, slug bound, loopback only', async () => {
    let now = 1_000_000;
    const joined: string[] = [];
    server = await startTalkServer({
      slug: 'example',
      assets: talkAssets(),
      clock: { now: () => now },
      join: async (room) => {
        joined.push(room);
        return { serverUrl: 'ws://127.0.0.1:7880', accessToken: 'header.payload</script>.signature' };
      },
    });
    const port = server.port;

    // First use: the page, with the room credential embedded as inert JSON.
    const link = server.issue('talk-example-1');
    expect(link).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/talk/example\\?t=[A-Za-z0-9_-]+$`));
    const first = await get(port, pathOf(link));
    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toContain('text/html');
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.headers['referrer-policy']).toBe('no-referrer');
    expect(first.body).toContain('"accessToken":"header.payload\\u003c/script\\u003e.signature"');
    expect(first.body).not.toContain('id="talk-config">null<');
    expect(joined).toEqual(['talk-example-1']);

    // Second use of the same link.
    const second = await get(port, pathOf(link));
    expect(second).toMatchObject({ status: 403, body: REFUSED_BODY });

    // Used after ten minutes.
    const late = server.issue('talk-example-2');
    now += TALK_TOKEN_TTL_MS;
    expect(await get(port, pathOf(late))).toMatchObject({ status: 403, body: REFUSED_BODY });

    // Used for another receptionist's slug.
    const other = server.issue('talk-example-3');
    expect(await get(port, pathOf(other).replace('/talk/example', '/talk/another'))).toMatchObject({
      status: 403,
      body: REFUSED_BODY,
    });
    // ...and the attempt spent it: the right slug no longer works either.
    expect(await get(port, pathOf(other))).toMatchObject({ status: 403, body: REFUSED_BODY });

    // A non-loopback Host (DNS rebinding) or Origin (another site) is refused and spends nothing.
    const guarded = server.issue('talk-example-4');
    for (const headers of <Record<string, string>[]>[
      { host: `cardea.example.com:${port}` },
      { host: `127.0.0.1:${port + 1}` },
      { origin: 'http://attacker.example' },
      { origin: `https://127.0.0.1:${port}` },
    ]) {
      expect(await get(port, pathOf(guarded), headers)).toMatchObject({ status: 403, body: REFUSED_BODY });
    }
    expect((await get(port, pathOf(guarded), { origin: `http://localhost:${port}` })).status).toBe(200);

    // A made-up token and no token at all.
    expect(await get(port, '/talk/example?t=not-a-token')).toMatchObject({ status: 403, body: REFUSED_BODY });
    expect(await get(port, '/talk/example')).toMatchObject({ status: 403, body: REFUSED_BODY });
    expect(joined).toEqual(['talk-example-1', 'talk-example-4']);

    // The page's script and the client bundle come from this server, not a CDN.
    const script = await get(port, '/talk.js');
    expect(script.status).toBe(200);
    expect(script.body).toContain('LivekitClient');
    const client = await get(port, '/livekit-client.js');
    expect(client.status).toBe(200);
    expect(client.body).toContain('LivekitClient');
    expect(first.body).not.toMatch(/https?:\/\/(?!127\.0\.0\.1)/);
  });
});
