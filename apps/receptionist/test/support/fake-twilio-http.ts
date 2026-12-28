// A fake of the Twilio SDK's HTTP client (s1-numbers-twilio): canned JSON for the account, available local
// numbers, pricing, incoming numbers (list, fetch, create, update), call recordings (start, update) and
// outbound calls (create, update), plus injected error responses.
// The SDK is real; only the wire is fake, so no test reaches the network. Numbers use the reserved
// fictional 555-01xx range and the credentials are sentinels.

import type { TwilioHttpClient } from '../../src/adapters/numbers/twilio/client.js';

/** Sentinel credentials: a test fails if either string shows up in a message or a log line. */
export const SENTINEL_SID = 'ACSENTINEL0000000000000000000000SID';
export const SENTINEL_TOKEN = 'SENTINEL-TOKEN-0000000000000000000';

export interface FakeRequest {
  method: string;
  path: string;
  host: string;
  params: Record<string, unknown>;
  data: Record<string, unknown>;
  /** The id of the call this request started. */
  callSid?: string;
}

export interface FakeErrorResponse {
  status: number;
  code?: number;
  message?: string;
}

type Route =
  | 'account'
  | 'available'
  | 'pricing'
  | 'incoming.list'
  | 'incoming.fetch'
  | 'incoming.create'
  | 'incoming.update'
  | 'recording.start'
  | 'recording.update'
  | 'call.create'
  | 'call.update';

export interface FakeTwilioOptions {
  accountType?: 'Trial' | 'Full';
  friendlyName?: string;
  /** Available numbers offered by the search, all voice-capable unless listed in `noVoice`. */
  available?: readonly string[];
  noVoice?: readonly string[];
  /** Local monthly price; `null` makes the pricing resource answer 404. */
  localPrice?: string | null;
  /** Owned numbers at start. */
  owned?: readonly { sid: string; phoneNumber: string; voiceUrl?: string }[];
  /** Errors by route, returned instead of the canned body. */
  errors?: Partial<Record<Route, FakeErrorResponse>>;
}

/** Twenty fictional numbers in the reserved 555-0100..0199 range. */
export function fictionalNumbers(count = 20, areaCode = '415'): string[] {
  return Array.from({ length: count }, (_, i) => `+1${areaCode}55501${String(i).padStart(2, '0')}`);
}

interface IncomingState {
  sid: string;
  phone_number: string;
  voice_url: string;
  voice_method: string;
  status_callback: string;
  status_callback_method: string;
}

export interface FakeTwilioHttp extends TwilioHttpClient {
  readonly requests: FakeRequest[];
  /** Requests matching one route. */
  calls(route: Route): FakeRequest[];
  voiceUrl(number: string): string | undefined;
  setError(route: Route, error: FakeErrorResponse | undefined): void;
}

function routeOf(method: string, host: string, path: string): Route | undefined {
  const m = method.toUpperCase();
  if (host.startsWith('pricing.') && /^\/v1\/PhoneNumbers\/Countries\/[A-Z]{2}$/.test(path)) return 'pricing';
  if (/^\/2010-04-01\/Accounts\/[^/]+\.json$/.test(path) && m === 'GET') return 'account';
  if (/\/Calls\/[^/]+\/Recordings\.json$/.test(path) && m === 'POST') return 'recording.start';
  if (/\/Calls\/[^/]+\/Recordings\/[^/]+\.json$/.test(path) && m === 'POST') return 'recording.update';
  if (/\/Calls\.json$/.test(path) && m === 'POST') return 'call.create';
  if (/\/Calls\/[^/]+\.json$/.test(path) && m === 'POST') return 'call.update';
  if (/\/AvailablePhoneNumbers\/[A-Z]{2}\/(Local|TollFree)\.json$/.test(path)) return 'available';
  if (/\/IncomingPhoneNumbers\.json$/.test(path)) return m === 'POST' ? 'incoming.create' : 'incoming.list';
  if (/\/IncomingPhoneNumbers\/[^/]+\.json$/.test(path)) return m === 'POST' ? 'incoming.update' : 'incoming.fetch';
  return undefined;
}

export function createFakeTwilioHttp(opts: FakeTwilioOptions = {}): FakeTwilioHttp {
  const requests: FakeRequest[] = [];
  const errors = new Map(Object.entries(opts.errors ?? {}) as [Route, FakeErrorResponse][]);
  const available = opts.available ?? fictionalNumbers();
  const noVoice = new Set(opts.noVoice ?? []);
  const incoming = new Map<string, IncomingState>();
  let nextSid = 1;
  const newSid = () => `PN${String(nextSid++).padStart(32, '0')}`;
  for (const n of opts.owned ?? []) {
    incoming.set(n.sid, {
      sid: n.sid,
      phone_number: n.phoneNumber,
      voice_url: n.voiceUrl ?? '',
      voice_method: 'POST',
      status_callback: '',
      status_callback_method: 'POST',
    });
  }

  const json = (statusCode: number, body: unknown) => ({ statusCode, body: JSON.stringify(body), headers: {} });
  const fail = (e: FakeErrorResponse, path: string) =>
    json(e.status, {
      code: e.code ?? e.status * 100,
      // Real Twilio messages can echo the request path, which holds the account SID: the client must
      // never copy them. This one carries both sentinels on purpose.
      message: e.message ?? `The requested resource ${path} failed for ${SENTINEL_SID} / ${SENTINEL_TOKEN}`,
      more_info: 'https://example.com/docs/errors',
      status: e.status,
    });

  const record = (n: IncomingState) => ({
    ...n,
    account_sid: SENTINEL_SID,
    friendly_name: n.phone_number,
    capabilities: { voice: true, sms: true, mms: false, fax: false },
  });

  const fake: FakeTwilioHttp = {
    requests,
    voiceUrl: (number) => [...incoming.values()].find((n) => n.phone_number === number)?.voice_url,
    calls: (route) => requests.filter((r) => routeOf(r.method, r.host, r.path) === route),
    setError(route, error) {
      if (error === undefined) errors.delete(route);
      else errors.set(route, error);
    },
    async request(req) {
      const url = new URL(req.uri);
      const entry: FakeRequest = {
        method: req.method.toUpperCase(),
        path: url.pathname,
        host: url.hostname,
        params: { ...((req.params as Record<string, unknown>) ?? {}) },
        data: { ...((req.data as Record<string, unknown>) ?? {}) },
      };
      requests.push(entry);
      const route = routeOf(entry.method, entry.host, entry.path);
      if (route === undefined) return fail({ status: 404, code: 20404 }, entry.path);
      const error = errors.get(route);
      if (error) return fail(error, entry.path);

      switch (route) {
        case 'account':
          return json(200, {
            sid: SENTINEL_SID,
            friendly_name: opts.friendlyName ?? `Example workspace ${SENTINEL_SID}`,
            type: opts.accountType ?? 'Full',
            status: 'active',
          });
        case 'available': {
          const country = entry.path.split('/').at(-2) ?? 'US';
          const pageSize = Number(entry.params.PageSize ?? 50);
          const rows = available.slice(0, Math.max(pageSize, 1)).map((phone) => ({
            friendly_name: phone,
            phone_number: phone,
            locality: 'Example City',
            region: 'EX',
            iso_country: country,
            capabilities: { voice: !noVoice.has(phone), SMS: true, MMS: false },
          }));
          return json(200, { available_phone_numbers: rows, uri: entry.path });
        }
        case 'pricing':
          if (opts.localPrice === null) return fail({ status: 404, code: 20404 }, entry.path);
          return json(200, {
            country: 'Example',
            iso_country: entry.path.split('/').at(-1),
            phone_number_prices: [
              { number_type: 'local', base_price: opts.localPrice ?? '1.15', current_price: opts.localPrice ?? '1.15' },
              { number_type: 'toll free', base_price: '2.15', current_price: '2.15' },
            ],
            price_unit: 'usd',
            url: `https://pricing.twilio.com${entry.path}`,
          });
        case 'incoming.list':
          return json(200, {
            incoming_phone_numbers: [...incoming.values()].map(record),
            next_page_uri: null,
            page: 0,
            page_size: 50,
            uri: entry.path,
          });
        case 'incoming.create': {
          const phone = String(entry.data.PhoneNumber ?? '');
          const state: IncomingState = {
            sid: newSid(),
            phone_number: phone,
            voice_url: '',
            voice_method: 'POST',
            status_callback: '',
            status_callback_method: 'POST',
          };
          incoming.set(state.sid, state);
          return json(201, record(state));
        }
        case 'recording.start': {
          const callSid = entry.path.split('/').at(-2) ?? '';
          return json(201, {
            sid: `RE${String(nextSid++).padStart(32, '0')}`,
            call_sid: callSid,
            status: 'in-progress',
          });
        }
        case 'recording.update': {
          const sid = (entry.path.split('/').at(-1) ?? '').replace(/\.json$/, '');
          return json(200, { sid, status: String(entry.data.Status ?? 'stopped') });
        }
        case 'call.create':
          entry.callSid = `call-outbound-${String(nextSid++).padStart(4, '0')}`;
          return json(201, {
            sid: entry.callSid,
            to: entry.data.To,
            from: entry.data.From,
            status: 'queued',
          });
        case 'call.update': {
          const sid = (entry.path.split('/').at(-1) ?? '').replace(/\.json$/, '');
          return json(200, { sid, status: String(entry.data.Status ?? 'in-progress') });
        }
        case 'incoming.fetch':
        case 'incoming.update': {
          const sid = (entry.path.split('/').at(-1) ?? '').replace(/\.json$/, '');
          const state = incoming.get(sid);
          if (!state) return fail({ status: 404, code: 20404 }, entry.path);
          if (route === 'incoming.update') {
            if (entry.data.VoiceUrl !== undefined) state.voice_url = String(entry.data.VoiceUrl);
            if (entry.data.VoiceMethod !== undefined) state.voice_method = String(entry.data.VoiceMethod);
            if (entry.data.StatusCallback !== undefined) state.status_callback = String(entry.data.StatusCallback);
            if (entry.data.StatusCallbackMethod !== undefined) {
              state.status_callback_method = String(entry.data.StatusCallbackMethod);
            }
          }
          return json(200, record(state));
        }
      }
    },
  };
  return fake;
}
