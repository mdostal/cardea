import { describe, expect, it } from 'vitest';
import {
  ANNEX_TOKEN,
  bearer,
  FULL_TOKEN,
  fixture,
  openStream,
  READ_TOKEN,
  streamPath,
  streamServer,
} from './support.js';

describe('event stream auth', () => {
  it('stream needs a bearer header with read_sensitive for that receptionist', async () => {
    const f = fixture();
    const { app } = await streamServer(f);
    const path = streamPath();

    const cases: { name: string; url: string; headers: Record<string, string>; status: number }[] = [
      { name: 'no token', url: path, headers: {}, status: 401 },
      { name: 'query token', url: `${path}&token=${FULL_TOKEN}&access_token=${FULL_TOKEN}`, headers: {}, status: 401 },
      {
        name: 'cookie token',
        url: path,
        headers: { cookie: `token=${FULL_TOKEN}; bearer=${FULL_TOKEN}` },
        status: 401,
      },
      { name: 'read-only token', url: path, headers: bearer(READ_TOKEN), status: 403 },
      { name: 'token for another receptionist', url: path, headers: bearer(ANNEX_TOKEN), status: 403 },
    ];
    for (const c of cases) {
      const res = await app.inject({ method: 'GET', url: c.url, headers: c.headers });
      expect(res.statusCode, c.name).toBe(c.status);
      // No frame, no stream headers, no CORS header.
      expect(res.headers['content-type'], c.name).not.toContain('text/event-stream');
      expect(res.body, c.name).not.toMatch(/^(id|event|data):/m);
      expect(res.headers['access-control-allow-origin'], c.name).toBeUndefined();
    }
    expect(f.streams.count()).toBe(0);
    expect(f.listeners()).toBe(0);
  });

  it('the allowed token gets the stream headers and no CORS header', async () => {
    const f = fixture();
    const { port } = await streamServer(f);
    const reader = await openStream(port, streamPath(), { ...bearer(FULL_TOKEN), origin: 'https://example.com' });
    expect(reader.response.statusCode).toBe(200);
    expect(reader.response.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(reader.response.headers['cache-control']).toBe('no-store');
    expect(reader.response.headers['x-accel-buffering']).toBe('no');
    expect(Object.keys(reader.response.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]);
    reader.close();
  });

  it('a token limited to a receptionist streams that receptionist', async () => {
    const f = fixture();
    const { port } = await streamServer(f);
    const reader = await openStream(port, streamPath('annex'), bearer(ANNEX_TOKEN));
    expect(reader.response.statusCode).toBe(200);
    reader.close();
  });

  it('a bad slug, session or Last-Event-ID is a 400 without a stream', async () => {
    const f = fixture();
    const { app } = await streamServer(f);
    const auth = bearer(FULL_TOKEN);
    for (const [url, headers] of [
      ['/api/v1/events/stream', auth],
      [streamPath('../etc'), auth],
      [`${streamPath()}&session=a%0Ab`, auth],
      [streamPath(), { ...auth, 'last-event-id': 'seven' }],
    ] as const) {
      const res = await app.inject({ method: 'GET', url, headers });
      expect(res.statusCode, url).toBe(400);
    }
    expect(f.streams.count()).toBe(0);
  });
});
