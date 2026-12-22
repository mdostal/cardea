// A stand-in for Sinch (PANT-3027): the Numbers API v1 and the Voice API v2 calls Cardea makes, behind
// an injectable `fetch` or the global one, and the signed webhooks Sinch sends. Fixture ids and fake
// numbers in the 555 range only; nothing reaches the network.
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';
import { sinchSignature } from '../../src/adapters/channel/phone-sinch/protocol.js';
import { TEST_PUBLIC_URL } from './fake-carrier.js';
import { type fakeInstall, NO_PHONE } from './fake-providers.js';

export const SINCH_NUMBER = '+14155550107';
export const SINCH_KEYS = {
  projectId: '00000000-0000-4000-8000-00000000a001',
  keyId: 'fixture-key-id',
  keySecret: 'fixture-key-secret',
  serviceId: '00000000-0000-4000-8000-00000000a002',
};
/** The fake service's signing secret, base64 as Sinch gives it. */
export const SINCH_SECRET = Buffer.from('fixture-sinch-service-secret').toString('base64');

interface Active {
  phoneNumber: string;
  capability: string[];
  voiceConfiguration: { type: string; appId: string | null };
}

/** A fake Sinch project with three voice numbers for rent; `stub()` puts it behind the global `fetch`. */
export function sinchServer() {
  const available = [SINCH_NUMBER, '+14155550108', '+14155550109'];
  const active = new Map<string, Active>();
  const service = { serviceSecret: SINCH_SECRET, callBehavior: { type: 'WEBHOOK', webhook: { url: '' } } };
  const calls: string[] = [];
  const patches: { session: string; callName: string; commands: object[] }[] = [];
  const numbers = `/v1/projects/${SINCH_KEYS.projectId}`;
  const voice = `/v2/projects/${SINCH_KEYS.projectId}`;
  const auth = `Basic ${Buffer.from(`${SINCH_KEYS.keyId}:${SINCH_KEYS.keySecret}`).toString('base64')}`;

  const fetcher = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const path = decodeURIComponent(url.pathname);
    calls.push(`${method} ${url.hostname} ${path}`);
    if (new Headers(init.headers).get('authorization') !== auth) return new Response(null, { status: 401 });
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (url.hostname === 'voice.api.sinch.com') {
      if (path === `${voice}/services/${SINCH_KEYS.serviceId}`) {
        if (method === 'PATCH') service.callBehavior = body.callBehavior;
        return Response.json(service);
      }
      const leg = path.match(/^.*\/sessions\/([^/]+)\/calls\/([^/]+)$/);
      if (leg && method === 'PATCH' && path.startsWith(voice)) {
        patches.push({ session: leg[1] as string, callName: leg[2] as string, commands: body.commands });
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 404 });
    }
    if (url.hostname !== 'numbers.api.sinch.com' || !path.startsWith(numbers))
      return new Response(null, { status: 404 });
    const rest = path.slice(numbers.length);
    if (rest === '/availableNumbers' && method === 'GET') {
      const size = Number(url.searchParams.get('size') ?? 10);
      const offers = available.filter((n) => !active.has(n)).slice(0, size);
      return Response.json({ availableNumbers: offers.map((phoneNumber) => ({ phoneNumber, capability: ['VOICE'] })) });
    }
    const rent = rest.match(/^\/availableNumbers\/(\+\d+):rent$/);
    if (rent && method === 'POST') {
      const e164 = rent[1] as string;
      if (!available.includes(e164) || active.has(e164)) return new Response(null, { status: 400 });
      const record = { phoneNumber: e164, capability: ['VOICE'], voiceConfiguration: body.voiceConfiguration };
      active.set(e164, record);
      return Response.json(record);
    }
    if (rest === '/activeNumbers' && method === 'GET') {
      // Pages of two, whatever page size was asked: Sinch may return fewer than asked.
      const all = [...active.values()];
      const from = Number(url.searchParams.get('pageToken') ?? 0);
      const next = from + 2 < all.length ? String(from + 2) : '';
      return Response.json({ activeNumbers: all.slice(from, from + 2), nextPageToken: next });
    }
    const one = rest.match(/^\/activeNumbers\/(\+\d+)$/);
    const record = one ? active.get(one[1] as string) : undefined;
    if (!record) return new Response(null, { status: 404 });
    if (method === 'PATCH') record.voiceConfiguration = body.voiceConfiguration;
    return Response.json(record);
  }) as typeof fetch;

  return {
    fetch: fetcher,
    calls,
    patches,
    service,
    active,
    /** Answers every non-loopback `fetch` of the test with this project. */
    stub() {
      const local = globalThis.fetch;
      vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
        new URL(String(input)).hostname === '127.0.0.1' ? local(input, init) : fetcher(input, init),
      );
      return this;
    },
  };
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** An id of the shape Sinch gives calls and sessions. */
export const ulid = () => [...randomBytes(26)].map((b) => CROCKFORD[b % 32]).join('');

/** The request Sinch sends for `event` to `path`, signed with `secret`. */
export function sinchWebhook(path: string, event: object, secret = SINCH_SECRET) {
  const body = JSON.stringify(event);
  const contentType = 'application/json; charset=utf-8';
  const timestamp = new Date().toISOString();
  const signature = sinchSignature(secret, {
    body: Buffer.from(body),
    contentType,
    timestamp,
    path: new URL(TEST_PUBLIC_URL + path).pathname,
  });
  return {
    path,
    query: '',
    body,
    headers: {
      'content-type': contentType,
      'x-timestamp': timestamp,
      authorization: `service ${SINCH_KEYS.serviceId}:${signature}`,
    },
  };
}

/** The answers file of a Sinch setup on the fake install, greeting with "Welcome to our studio." */
export function sinchAnswers(h: ReturnType<typeof fakeInstall>) {
  const file = (name: string, value: string) => {
    const path = join(h.scratch, `sinch.${name}`);
    writeFileSync(path, value, { mode: 0o600 });
    return path;
  };
  return h.answersFile({
    ...NO_PHONE,
    'reach.phone': true,
    'reach.carrier': 'sinch',
    'numbers.sinch.PROJECT_ID_FILE': file('project', SINCH_KEYS.projectId),
    'numbers.sinch.KEY_ID_FILE': file('key', SINCH_KEYS.keyId),
    'numbers.sinch.KEY_SECRET_FILE': file('secret', SINCH_KEYS.keySecret),
    'numbers.sinch.SERVICE_ID_FILE': file('service', SINCH_KEYS.serviceId),
    'numbers.sinch.number_choice': 'search_and_buy',
    'channel.phone-sinch.DEEPGRAM_API_KEY_FILE': join(h.scratch, 'speech.key'),
    'phone.buy': 'first_match',
    'public_address.provider': 'cloudflared',
    'screening.greeting': 'Welcome to our studio.',
  });
}
