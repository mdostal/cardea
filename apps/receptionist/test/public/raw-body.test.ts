import { describe, expect, it } from 'vitest';
import { PUBLIC_LIMITS, PUBLIC_NOT_FOUND_BODY } from '../../src/http/public.js';
import { newRouteId } from '../../src/public/route-id.js';
import { fakeInstance, memoryBindings, mountedServer, send } from './support.js';

describe('S1.72 raw body', () => {
  it('raw bytes are preserved', async () => {
    const id = newRouteId();
    const instance = fakeInstance('studio');
    const server = await mountedServer(memoryBindings({ [id]: { scopeId: 'studio', instance } }));
    const url = `${server.url}/hooks/${id}/voice`;

    // Multibyte text, a body that is not valid UTF-8, JSON that does not parse, and a trailing newline.
    const bodies: [string, Buffer][] = [
      ['application/x-www-form-urlencoded', Buffer.from('Caller=Zo%C3%AB&Note=café 日本語 \u{1f600}\n', 'utf8')],
      ['application/json', Buffer.from('{"text": "naïve",  "spaces":   true }\r\n\n', 'utf8')],
      ['application/json', Buffer.from('{not json', 'utf8')],
      ['application/octet-stream', Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x0a, 0x0d, 0x0a])],
      ['text/plain; charset=utf-8', Buffer.from('\n', 'utf8')],
      ['text/unknown-type', Buffer.from('x=1&x=2', 'utf8')],
    ];
    for (const [type, body] of bodies) {
      const answer = await send(url, {
        method: 'POST',
        headers: { 'content-type': type, 'content-length': String(body.length), 'x-example-signature': 'sig-fixture' },
        body,
      });
      expect(answer.status, type).toBe(200);
      const seen = instance.requests.at(-1);
      expect(Buffer.isBuffer(seen?.rawBody), type).toBe(true);
      expect(seen?.rawBody?.equals(body), type).toBe(true);
      expect(seen?.headers['content-type']).toBe(type);
      expect(seen?.headers['x-example-signature']).toBe('sig-fixture');
    }
    expect(instance.requests).toHaveLength(bodies.length);

    // No content type at all, and no body at all.
    const bare = Buffer.from('a=1\n', 'utf8');
    expect(
      (await send(url, { method: 'POST', headers: { 'content-length': String(bare.length) }, body: bare })).status,
    ).toBe(200);
    expect(instance.requests.at(-1)?.rawBody?.equals(bare)).toBe(true);
    expect((await send(url, { method: 'POST' })).status).toBe(200);
    expect(instance.requests.at(-1)?.rawBody).toEqual(Buffer.alloc(0));

    // A template without rawBody gets no body in any form.
    expect((await send(`${server.url}/hooks/${id}/plain`, { method: 'POST', body: 'a=1' })).status).toBe(200);
    expect(instance.requests.at(-1)).not.toHaveProperty('rawBody');
    expect(instance.requests.at(-1)).not.toHaveProperty('body');
  });

  it('oversize body is rejected', async () => {
    const id = newRouteId();
    const instance = fakeInstance('studio');
    const server = await mountedServer(memoryBindings({ [id]: { scopeId: 'studio', instance } }));
    const url = `${server.url}/hooks/${id}/voice`;
    expect(PUBLIC_LIMITS.bodyBytes).toBe(64 * 1024);

    const atLimit = Buffer.alloc(PUBLIC_LIMITS.bodyBytes, 0x61);
    expect((await send(url, { method: 'POST', body: atLimit })).status).toBe(200);
    expect(instance.requests).toHaveLength(1);
    expect(instance.requests[0]?.rawBody?.length).toBe(PUBLIC_LIMITS.bodyBytes);

    // One byte over, with and without a declared length: the fixed refusal, and the handler never runs.
    const over = Buffer.alloc(PUBLIC_LIMITS.bodyBytes + 1, 0x61);
    const framings: Record<string, string>[] = [
      { 'content-length': String(over.length) },
      { 'transfer-encoding': 'chunked' },
    ];
    for (const headers of framings) {
      const answer = await send(url, { method: 'POST', headers, body: over });
      expect(answer.status).toBe(404);
      expect(answer.body).toBe(PUBLIC_NOT_FOUND_BODY);
    }
    expect(instance.requests).toHaveLength(1);
    expect(server.faults).toEqual([]);
  });
});
