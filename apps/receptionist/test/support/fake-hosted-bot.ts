// A fake hosted meeting-bot service (j3-hosted-bot-join): the requests and events its documentation
// describes, as the build-time check read it on 2026-12-14, with the meeting behind it scripted. It
// answers through `fetch` and signs its events; nothing reaches a network.

import { createHmac } from 'node:crypto';
import type { PublicRequest } from '../../src/contracts/public-routes.js';
import { PUBLIC_PING_BODY } from '../../src/http/public.js';

/** Put into everything the fake service says that must go no further. */
export const SERVICE_MARKER = 'MARKER-SERVICE-TEXT-93de';
export const HOSTED_KEY = 'hosted-key-MARKER-KEY-51bb';
/** `whsec_` and base64, as the service gives it out; the text inside is the marker. */
export const HOSTED_SIGNING = `whsec_${Buffer.from('signing-secret-MARKER-SIGN-77aa').toString('base64')}`;
export const PUBLIC_URL = 'https://desk.example.com';

/** Where the next bot goes. */
export type BotWay = 'in' | 'waiting' | { over: 'call_ended' | 'fatal'; sub: string } | 'not_recording';

/** How the service meets one create request, instead of making a bot. */
export type CreateFault = number | { status: number; retryAfter: string } | 'silent' | 'lost' | 'made_but_silent';

export interface FakeBot {
  id: string;
  body: Record<string, unknown>;
  changes: { code: string; sub_code: string | null; message: string }[];
  left: boolean;
}

export interface SentToService {
  method: string;
  path: string;
  authorization: string | null;
  headers: Record<string, string>;
  // biome-ignore lint/suspicious/noExplicitAny: each test reads the fields of the request it caused.
  body: any;
}

export interface FakeHostedBot {
  fetch: typeof fetch;
  requests: SentToService[];
  bots: FakeBot[];
  /** What the next bots do. */
  next: BotWay;
  /** Met in order by the next create requests. */
  faults: CreateFault[];
  /** Keys the service takes. */
  keys: string[];
  /** False: nothing answers any more. */
  up: boolean;
  /** Cardea's public address answers the reachability check. */
  publicUp: boolean;
  to(method: string, ending: string): SentToService[];
  move(code: string, sub?: string): void;
}

export function fakeHostedBot(): FakeHostedBot {
  const silent = (signal: AbortSignal | null | undefined) =>
    new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  const json = (status: number, data: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
  const said = { detail: `No. ${SERVICE_MARKER}` };

  const described = (bot: FakeBot) => ({
    id: bot.id,
    status_changes: bot.changes.map((change, i) => ({ ...change, created_at: `2026-12-14T00:00:0${i % 10}Z` })),
  });
  const change = (bot: FakeBot, code: string, sub: string | null = null) =>
    bot.changes.push({ code, sub_code: sub, message: SERVICE_MARKER });

  const made = (body: Record<string, unknown>): FakeBot => {
    const n = String(fake.bots.length + 1).padStart(12, '0');
    const bot: FakeBot = { id: `00000000-0000-4000-8000-${n}`, body, changes: [], left: false };
    fake.bots.push(bot);
    change(bot, 'joining_call');
    if (fake.next === 'waiting') change(bot, 'in_waiting_room');
    else if (fake.next === 'not_recording') change(bot, 'in_call_not_recording');
    else if (fake.next === 'in') {
      change(bot, 'in_call_not_recording');
      change(bot, 'in_call_recording');
    } else change(bot, fake.next.over, fake.next.sub);
    return bot;
  };

  const fake: FakeHostedBot = {
    requests: [],
    bots: [],
    next: 'in',
    faults: [],
    keys: [HOSTED_KEY],
    up: true,
    publicUp: true,
    to: (method, ending) => fake.requests.filter((r) => r.method === method && r.path.endsWith(ending)),
    move(code, sub) {
      const bot = fake.bots.at(-1);
      if (bot === undefined) throw new Error('there is no bot');
      change(bot, code, sub ?? null);
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.origin === PUBLIC_URL) {
        if (!fake.publicUp) throw new TypeError('fetch failed');
        return new Response(PUBLIC_PING_BODY);
      }
      const headers = Object.fromEntries(new Headers(init?.headers));
      const method = init?.method ?? 'GET';
      const path = `${url.pathname.replace('/api/v1', '')}${url.search}`;
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
      fake.requests.push({ method, path, authorization: headers.authorization ?? null, headers, body });
      if (!/^[a-z0-9-]+\.recall\.ai$/.test(url.host)) throw new Error(`a request to another host: ${url.host}`);
      if (!fake.up) throw new TypeError(`fetch failed ${SERVICE_MARKER}`);
      if (!fake.keys.includes(headers.authorization ?? '')) return json(401, said);

      if (path === '/bot/' && method === 'POST') {
        const fault = fake.faults.shift();
        if (fault === 'lost') throw new TypeError(`fetch failed ${SERVICE_MARKER}`);
        if (fault === 'made_but_silent') made(body);
        if (fault === 'silent' || fault === 'made_but_silent') return silent(init?.signal);
        if (typeof fault === 'number') return json(fault, said);
        if (fault !== undefined) return json(fault.status, said, { 'retry-after': fault.retryAfter });
        return json(201, described(made(body)));
      }
      if (url.pathname === '/api/v1/bot/' && method === 'GET') {
        const mark = url.searchParams.get('metadata__cardea_meeting');
        const marked = fake.bots.filter(
          (bot) => mark === null || (bot.body.metadata as Record<string, unknown>).cardea_meeting === mark,
        );
        return json(200, { next: null, results: marked.map(described) });
      }
      const [, id, what = ''] = /^\/bot\/([^/]+)\/(?:([a-z_]+)\/)?$/.exec(path) ?? [];
      const bot = fake.bots.find((one) => one.id === id);
      if (bot === undefined) return json(404, said);
      if (what === '' && method === 'GET') return json(200, described(bot));
      if (what === 'leave_call' && method === 'POST') {
        if (bot.left) return json(400, said);
        bot.left = true;
        change(bot, 'call_ended', 'bot_received_leave_call');
        return json(200, described(bot));
      }
      if (what === 'output_audio' && method === 'POST') return json(200, described(bot));
      if (what === 'output_audio' && method === 'DELETE') return new Response(null, { status: 204 });
      return json(404, said);
    }) as typeof fetch,
  };
  return fake;
}

let messages = 0;

export interface Signing {
  id?: string;
  /** Seconds. */
  at: number;
  secret?: string;
  signature?: string | null;
}

/** One event as the service sends it: the exact bytes, with its signature over them. */
export function signed(event: unknown, { id, at, secret = HOSTED_SIGNING, signature }: Signing): PublicRequest {
  messages += 1;
  const rawBody = Buffer.from(typeof event === 'string' ? event : JSON.stringify(event));
  const name = id ?? `msg-${messages}`;
  const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
  const made = `v1,${createHmac('sha256', key).update(`${name}.${at}.`).update(rawBody).digest('base64')}`;
  const given = signature === undefined ? made : signature;
  return {
    method: 'POST',
    routeId: 'route-example',
    pathSuffix: 'events',
    path: '/hooks/route-example/events',
    query: '',
    headers: {
      'webhook-id': name,
      'webhook-timestamp': String(at),
      ...(given === null ? {} : { 'webhook-signature': given }),
    },
    rawBody,
  };
}

interface Who {
  id: number;
  name: string | null;
}

const participant = ({ id, name }: Who) => ({
  id,
  name,
  is_host: false,
  platform: 'desktop',
  extra_data: {},
  email: 'guest@example.com',
});
const envelope = (event: string, botId: string, data: unknown) => ({
  event,
  data: {
    data,
    realtime_endpoint: { id: 'endpoint-1', metadata: {} },
    recording: { id: 'recording-1', metadata: {} },
    bot: { id: botId, metadata: {} },
  },
});

/** Somebody said `text`, beginning `at` seconds into the recording. */
export const said = (botId: string, who: Who, text: string, at: number, event = 'transcript.data') =>
  envelope(event, botId, {
    words: text.split(' ').map((word, i) => ({
      text: word,
      start_timestamp: { relative: at + i / 4 },
      end_timestamp: { relative: at + (i + 1) / 4 },
    })),
    language_code: 'en',
    participant: participant(who),
  });

export const moved = (botId: string, who: Who, here: boolean) =>
  envelope(`participant_events.${here ? 'join' : 'leave'}`, botId, {
    participant: participant(who),
    timestamp: { absolute: '2026-12-14T00:00:00Z', relative: 1 },
    data: null,
  });
