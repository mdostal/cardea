// The Plivo side of a call test (PANT-2785, moved out of `wizard-e2e/plivo.test.ts`): a stand-in for
// Plivo's REST API behind the global `fetch`, the signed headers of its media socket, and the answers
// of a Plivo setup. Fake numbers in the 555 range only; nothing reaches the network.
import { createHmac, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { vi } from 'vitest';
import { TEST_PUBLIC_URL } from './fake-carrier.js';
import { loopbackTransport } from './fake-carrier-net.js';
import { fakePlivoRecordings } from './fake-plivo-recordings.js';
import { CARRIER_SID, CARRIER_TOKEN, type fakeInstall, NO_PHONE } from './fake-providers.js';

/** The number the fake Plivo account sells, without its plus. */
export const PLIVO_NUMBER = '14155550103';

/** The V3 signature headers Plivo sends when it opens the media socket at `path`. */
/** Plivo signed the stream's address as `http://` on the first real call (27 December 2026); its docs say `wss://`. */
export function wsHeaders(path: string, scheme = 'http:') {
  return {
    'x-plivo-signature-v3-nonce': 'socket',
    'x-plivo-signature-v3': createHmac('sha256', CARRIER_TOKEN)
      .update(`${TEST_PUBLIC_URL.replace('https:', scheme)}${path}.socket`)
      .digest('base64'),
  };
}

/** One form Plivo posts, signed as V3, to the service listening at `publicUrl`. */
export function plivoPost(publicUrl: string, path: string, form: Record<string, string>, nonce: string = randomUUID()) {
  const params = new URLSearchParams(form);
  params.sort();
  const signature = createHmac('sha256', CARRIER_TOKEN)
    .update(`${TEST_PUBLIC_URL + path}?${[...params].flat().join('')}.${nonce}`)
    .digest('base64');
  return loopbackTransport(publicUrl).post({
    path,
    pathSuffix: path.split('/').at(-1) ?? '',
    query: '',
    body: params.toString(),
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-plivo-signature-v3': signature,
      'x-plivo-signature-v3-nonce': nonce,
    },
  });
}

/** Stubs `fetch` with Plivo's account, number and application API. `loseResponse` loses the purchase's answer. */
export function carrier(loseResponse = false) {
  const number = PLIVO_NUMBER;
  let purchased = false;
  let app: Record<string, string> = {};
  let attached = false;
  const calls: string[] = [];
  const dials: Record<string, string>[] = [];
  /** The ids of the calls the account has up, whoever placed them. */
  const live = new Set<string>();
  const localFetch = globalThis.fetch;
  const recordings = fakePlivoRecordings(`Basic ${Buffer.from(`${CARRIER_SID}:${CARRIER_TOKEN}`).toString('base64')}`);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    // The sound encoder loads its own code from a `data:` address.
    if (new URL(url).hostname === '127.0.0.1' || new URL(url).protocol === 'data:') return localFetch(url, init);
    const recording = await recordings.answer(url, init);
    if (recording !== undefined) return recording;
    const path = new URL(url).pathname.split('/').slice(4).join('/');
    calls.push(`${init.method} ${path}`);
    const body = JSON.parse(String(init.body ?? '{}'));
    // Reading the call list (calls that never arrived, PANT-3654) rings nobody; only a POST places a call.
    if (path === 'Call/' && (init.method ?? 'GET') === 'GET')
      return Response.json(new URL(url).searchParams.has('status') ? { calls: [...live] } : { objects: [] });
    if (path === 'Call/') {
      const request_uuid = randomUUID();
      dials.push({ ...body, request_uuid });
      return Response.json({ request_uuid });
    }
    // Ending a call or taking back a request to ring (PANT-4151); without an id Plivo would end every call.
    if (init.method === 'DELETE' && /^(Call|Request)\/[-0-9a-f]{36}\/$/.test(path))
      return new Response(null, { status: 204 });
    if (!path) return Response.json({ account_type: 'standard' });
    if (path === 'PhoneNumber/')
      return Response.json({ objects: [{ number, voice_enabled: true, monthly_rental_rate: '0.50' }] });
    if (path === 'Number/') return Response.json({ objects: purchased ? [{ number }] : [] });
    if (path === `PhoneNumber/${number}/`) {
      purchased = true;
      if (loseResponse) throw new Error(CARRIER_TOKEN);
      return Response.json({ status: 'fulfilled' });
    }
    if (path === `Number/${number}/`) {
      if (body.app_id === '123') attached = true;
      return Response.json({ application: attached ? '/v1/Account/account/Application/123/' : null });
    }
    if (path === 'Application/' || path === 'Application/123/') {
      if (init.method === 'POST') app = { ...app, ...body };
      return Response.json({ ...app, app_id: '123' });
    }
    throw new Error('Unexpected request');
  });
  return { calls, dials, live, recordings, application: () => app, attached: () => attached };
}

/** The answers file of a Plivo setup on the fake install, greeting with "Welcome to our studio." */
export function plivoAnswers(
  h: ReturnType<typeof fakeInstall>,
  overrides: Record<string, string | boolean | undefined> = {},
) {
  return h.answersFile({
    ...NO_PHONE,
    'reach.phone': true,
    'reach.carrier': 'plivo',
    'numbers.plivo.AUTH_ID_FILE': join(h.scratch, 'carrier.sid'),
    'numbers.plivo.AUTH_TOKEN_FILE': join(h.scratch, 'carrier.token'),
    'numbers.plivo.number_choice': 'search_and_buy',
    'stt.deepgram.DEEPGRAM_API_KEY_FILE': join(h.scratch, 'speech.key'),
    'phone.buy': 'first_match',
    'public_address.provider': 'cloudflared',
    'screening.greeting': 'Welcome to our studio.',
    // A recorded call says so first and is recorded at Plivo (PANT-3736): a test that wants it asks for it.
    'recording.audio_default': false,
    ...overrides,
  });
}
