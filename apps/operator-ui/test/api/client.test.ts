import { describe, expect, it, vi } from 'vitest';
import { createOperationsClient, OperationError } from '../../src/api/client';
import { createMemorySession } from '../../src/api/session';

declare module '../../src/api/operations' {
  interface Operations {
    'test.write': { input: { slug: string; confirm?: string }; output: { changed: boolean } };
  }
}

const TOKEN = 'tok_0123456789abcdef';

interface Seen {
  url: string;
  init: RequestInit;
  headers: Headers;
  body: unknown;
}

function fakeFetch(answers: Response[]) {
  const seen: Seen[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    seen.push({
      url: String(input),
      init,
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const answer = answers.shift();
    if (!answer) throw new Error('no more answers');
    return answer;
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, seen };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('UI.25 operations client', () => {
  it('bearer in header only', async () => {
    const { fetch, seen } = fakeFetch([
      json(200, {
        data: { receptionists: [{ slug: 'front-desk', level: 'screening' }] },
        untrusted: { 'receptionists[0].note': { text: 'hi', source: 'operator', truncated: false } },
      }),
    ]);
    const client = createOperationsClient({ session: createMemorySession(TOKEN), fetch });
    const result = await client.call('receptionist.list', {});

    expect(result).toEqual({
      kind: 'done',
      data: { receptionists: [{ slug: 'front-desk', level: 'screening' }] },
      untrusted: { 'receptionists[0].note': { text: 'hi', source: 'operator', truncated: false } },
    });
    const [request] = seen;
    expect(request?.url).toBe('/api/v1/operations/receptionist.list');
    expect(request?.url).not.toContain(TOKEN);
    expect(request?.init.method).toBe('POST');
    expect(request?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(request?.headers.get('content-type')).toBe('application/json');
    expect(request?.init.credentials).toBe('omit');
    expect(JSON.stringify(request?.body)).not.toContain(TOKEN);
  });

  it('confirm round trip', async () => {
    const text = 'turn off responding for front-desk';
    const { fetch, seen } = fakeFetch([
      json(409, { error: { code: 'confirm_required', message: text } }),
      json(200, { data: { changed: true }, untrusted: {} }),
    ]);
    const confirm = vi.fn(async () => true);
    const client = createOperationsClient({ session: createMemorySession(TOKEN), fetch });
    const result = await client.call('test.write', { slug: 'front-desk' }, { confirm });

    expect(confirm).toHaveBeenCalledWith(text);
    expect(seen).toHaveLength(2);
    expect(seen[0]?.body).toEqual({ slug: 'front-desk' });
    expect(seen[1]?.body).toEqual({ slug: 'front-desk', confirm: text });
    expect(seen[1]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(result).toEqual({ kind: 'done', data: { changed: true }, untrusted: {} });

    // Declining sends nothing more.
    const declined = fakeFetch([json(409, { error: { code: 'confirm_required', message: text } })]);
    const strict = createOperationsClient({ session: createMemorySession(TOKEN), fetch: declined.fetch });
    await expect(
      strict.call('test.write', { slug: 'front-desk' }, { confirm: async () => false }),
    ).rejects.toMatchObject({
      code: 'confirm_declined',
    });
    expect(declined.seen).toHaveLength(1);
  });

  it('401 signs out', async () => {
    const { fetch } = fakeFetch([json(401, { error: { code: 'unauthorized', message: 'no' } })]);
    const session = createMemorySession(TOKEN);
    const onUnauthorized = vi.fn();
    const client = createOperationsClient({ session, fetch, onUnauthorized });

    const error = await client.call('receptionist.list', {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OperationError);
    expect((error as OperationError).code).toBe('unauthorized');
    expect(session.token()).toBeNull();
    expect(onUnauthorized).toHaveBeenCalledTimes(1);

    // Signed out: nothing is sent.
    await expect(client.call('receptionist.list', {})).rejects.toMatchObject({ code: 'unauthorized' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('403 is forbidden and keeps the session', async () => {
    const { fetch } = fakeFetch([json(403, { error: { code: 'forbidden', message: 'read-only token' } })]);
    const session = createMemorySession(TOKEN);
    const client = createOperationsClient({ session, fetch });
    await expect(client.call('receptionist.list', {})).rejects.toMatchObject({ code: 'forbidden', status: 403 });
    expect(session.token()).toBe(TOKEN);
  });

  it('202 is a pending approval', async () => {
    const approval = { id: 'apr-0007', summary: 'Raise front-desk to responding', expires_at: '2026-12-12T12:00:00Z' };
    const { fetch } = fakeFetch([json(202, { data: { pending_approval: approval }, untrusted: {} })]);
    const client = createOperationsClient({ session: createMemorySession(TOKEN), fetch });
    const result = await client.call('test.write', { slug: 'front-desk' });
    expect(result).toEqual({ kind: 'pending_approval', approval, untrusted: {} });
  });
});

it('loads character bytes with the session bearer and refuses non-image responses', async () => {
  const { fetch, seen } = fakeFetch([new Response('png', { headers: { 'content-type': 'image/png' } }), json(200, {})]);
  const client = createOperationsClient({ session: createMemorySession(TOKEN), fetch });
  const load = () => client.characterImage('studio', 'hero', new AbortController().signal);
  expect(await load()).toBe('data:image/png;base64,cG5n');
  expect(seen[0]?.url).toBe('/api/v1/operations/character.gallery');
  expect(seen[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  expect(seen[0]?.headers.get('accept')).toBe('image/*');
  await expect(load()).rejects.toMatchObject({ code: 'bad_response' });
});

it('S20 fetches the live camera copy with the bearer in the header, null when there is none', async () => {
  const { fetch, seen } = fakeFetch([
    new Response('jpg', { headers: { 'content-type': 'image/jpeg' } }),
    json(404, { error: 'not_found' }),
    new Response('<b>no</b>', { headers: { 'content-type': 'text/html' } }),
  ]);
  const client = createOperationsClient({ session: createMemorySession(TOKEN), fetch });
  const load = () => client.liveCamera('meet-one', new AbortController().signal);
  expect(await load()).toBe('data:image/jpeg;base64,anBn');
  expect(seen[0]?.url).toBe('/api/live/meet-one/camera');
  expect(seen[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  expect(seen[0]?.url).not.toContain(TOKEN);
  expect(await load()).toBeNull();
  await expect(load()).rejects.toMatchObject({ code: 'bad_response' });
});

it('S20 fetches the meeting picture as a blob and the voice as a stream, with the bearer in the header', async () => {
  const { fetch, seen } = fakeFetch([
    new Response('jpg', { headers: { 'content-type': 'image/jpeg' } }),
    json(404, { error: 'not_found' }),
    new Response('ogg', { headers: { 'content-type': 'audio/webm;codecs=opus' } }),
    json(404, { error: 'not_found' }),
    new Response('<b>no</b>', { headers: { 'content-type': 'text/html' } }),
  ]);
  const client = createOperationsClient({ session: createMemorySession(TOKEN), fetch });
  const signal = new AbortController().signal;
  const room = await client.liveRoom('meet-one', signal);
  expect(await room?.text()).toBe('jpg');
  expect(seen[0]?.url).toBe('/api/live/meet-one/room');
  expect(seen[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  expect(await client.liveRoom('meet-one', signal)).toBeNull();

  const voice = await client.liveVoice('meet-one', signal);
  expect(voice?.type).toBe('audio/webm;codecs=opus');
  expect(await new Response(voice?.body).text()).toBe('ogg');
  expect(seen[2]?.url).toBe('/api/live/meet-one/voice');
  expect(seen[2]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  expect(seen[2]?.init.cache).toBe('no-store');
  expect(seen[2]?.url).not.toContain(TOKEN);
  expect(await client.liveVoice('meet-one', signal)).toBeNull();
  await expect(client.liveVoice('meet-one', signal)).rejects.toMatchObject({ code: 'bad_response' });
});
