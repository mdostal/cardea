// The Twilio numbers client (s1-numbers-twilio): the carrier's API for numbers, through `twilio`. The
// recorder (src/recording) and the dial-in join (channel/phone-twilio/meeting-dial.ts) make their own few
// requests; the rest of the phone channel uses the package's signature and TwiML helpers, which make none.
// It narrows the SDK to the six calls the numbers adapter needs, returns plain records, and turns every SDK failure into a
// `NumbersError` whose message Cardea writes itself, so neither the account SID nor the auth token can
// reach a message, a log line or an error's `cause`.
//
// Resources (twilio 6.4.0, checked at build time):
//   account          api.v2010.accounts(sid).fetch()                       GET /2010-04-01/Accounts/{sid}.json
//   available local  availablePhoneNumbers(cc).local.list({ voiceEnabled }) GET .../AvailablePhoneNumbers/{cc}/Local.json
//   toll free        availablePhoneNumbers(cc).tollFree.list({ ... })       GET .../AvailablePhoneNumbers/{cc}/TollFree.json
//   pricing          pricing.v1.phoneNumbers.countries(cc).fetch()        GET pricing.twilio.com/v1/PhoneNumbers/Countries/{cc}
//   incoming numbers incomingPhoneNumbers.create / list / (sid).fetch / (sid).update
// The SDK takes an `httpClient` option (an object with `request(opts)` resolving `{ statusCode, body }`);
// tests pass the fake in test/support/fake-twilio-http.ts, so no test reaches the network.

import type { Secret } from '@cardea/conversation';
import twilio from 'twilio';
import { NumbersError, type NumbersErrorKind } from '../../../contracts/numbers.js';

/** The SDK's HTTP client seam, typed structurally: `request` resolves the raw response. */
export interface TwilioHttpClient {
  request(opts: {
    method: string;
    uri: string;
    params?: object;
    data?: object;
    headers?: Record<string, string>;
    [key: string]: unknown;
  }): Promise<{ statusCode: number; body: unknown; headers?: unknown }>;
}

export interface TwilioAccountRecord {
  friendlyName: string;
  type: 'Trial' | 'Full';
  status: string;
}

export interface TwilioAvailableRecord {
  phoneNumber: string;
  locality?: string;
  region?: string;
  voice: boolean;
  sms?: boolean;
  /** none, any, local or foreign, as Twilio writes it. */
  addressRequirements?: string;
}

/** What the search takes. `AreaCode` and `InRegion` are for the United States and Canada. */
export interface TwilioSearch {
  tollFree?: boolean | undefined;
  areaCode?: number;
  contains?: string;
  inLocality?: string;
  inRegion?: string;
  limit: number;
}

export interface TwilioPriceRecord {
  numberType: string;
  basePrice?: string;
  currentPrice?: string;
}

export interface TwilioPricingRecord {
  priceUnit: string;
  prices: TwilioPriceRecord[];
}

export interface TwilioIncomingRecord {
  sid: string;
  phoneNumber: string;
  voiceUrl?: string;
  voiceMethod?: string;
  statusCallback?: string;
}

/** What the numbers adapter needs from Twilio, as plain data. */
export interface TwilioNumbersClient {
  fetchAccount(): Promise<TwilioAccountRecord>;
  /** Numbers with voice on offer: the local ones, or with `tollFree` the toll free ones. */
  searchNumbers(country: string, q: TwilioSearch): Promise<TwilioAvailableRecord[]>;
  /** The country's number prices, or `undefined` when the pricing resource gives none. */
  fetchPricing(country: string): Promise<TwilioPricingRecord | undefined>;
  createIncoming(phoneNumber: string): Promise<TwilioIncomingRecord>;
  listIncoming(): Promise<TwilioIncomingRecord[]>;
  fetchIncoming(sid: string): Promise<TwilioIncomingRecord>;
  updateIncoming(
    sid: string,
    u: { voiceUrl: string; voiceMethod: 'POST'; statusCallback?: string; statusCallbackMethod?: 'POST' },
  ): Promise<TwilioIncomingRecord>;
  /** Sets `VoiceCallerIdLookup` on a number (PANT-3641); absent for a company that copies Twilio's API without it. */
  setCallerIdLookup?(sid: string, on: boolean): Promise<void>;
  /** Whether that lookup is on there now (PANT-4168); undefined when the answer does not say. */
  callerIdLookup?(sid: string): Promise<boolean | undefined>;
}

export interface TwilioClientOptions {
  accountSid: Secret;
  authToken: Secret;
  httpClient?: TwilioHttpClient;
  /** Receives one line per failure (operation and kind, never a credential). */
  log?: (line: string) => void;
}

const MESSAGES: Record<Exclude<NumbersErrorKind, 'confirmation' | 'invalid'>, string> = {
  auth: 'Twilio refused the account credentials. Check the account SID and auth token in the wizard account step.',
  not_found: 'Twilio has no such resource on this account.',
  quota:
    'Twilio refused the request for a limit on this account (too many requests, or a trial or plan limit). Wait, or upgrade the account in the Twilio console.',
  unavailable: 'Twilio could not be reached or answered with a server error. Try again later.',
};

/** Maps an SDK failure to a kind by HTTP status; anything without a status is a transport failure. */
function kindOf(error: unknown): { kind: keyof typeof MESSAGES; code?: number } {
  const e = error as { status?: unknown; code?: unknown } | null;
  const status = typeof e?.status === 'number' ? e.status : undefined;
  const code = typeof e?.code === 'number' ? e.code : undefined;
  const withCode = <K extends keyof typeof MESSAGES>(kind: K) => (code === undefined ? { kind } : { kind, code });
  if (status === 401 || status === 403) return withCode('auth');
  if (status === 404) return withCode('not_found');
  if (status === 429) return withCode('quota');
  // The number was sold to somebody else in the meantime (https://www.twilio.com/docs/api/errors/21422).
  if (code === 21422) return withCode('not_found');
  // Twilio's 400-class limit codes: trial accounts may own one number (21404 style "trial" refusals,
  // 21452 "no numbers available"); treat them as limits, not bugs.
  if (status !== undefined && status >= 400 && status < 500) return withCode('quota');
  return withCode('unavailable');
}

/** Erases any occurrence of the given credential strings from a carrier-supplied string. */
export function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret.length > 0) out = out.split(secret).join('[redacted]');
  return out;
}

function str(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function incoming(record: {
  sid: string;
  phoneNumber: string;
  voiceUrl?: string | null;
  voiceMethod?: string | null;
  statusCallback?: string | null;
}): TwilioIncomingRecord {
  const out: TwilioIncomingRecord = { sid: record.sid, phoneNumber: record.phoneNumber };
  if (record.voiceUrl) out.voiceUrl = record.voiceUrl;
  if (record.voiceMethod) out.voiceMethod = record.voiceMethod;
  if (record.statusCallback) out.statusCallback = record.statusCallback;
  return out;
}

/** Builds the Twilio numbers client. Reveals the credentials only here, to hand them to the SDK. */
export function createTwilioClient(opts: TwilioClientOptions): TwilioNumbersClient {
  const sid = opts.accountSid.reveal();
  const token = opts.authToken.reveal();
  const sdk = twilio(sid, token, {
    autoRetry: false,
    ...(opts.httpClient ? { httpClient: opts.httpClient as never } : {}),
  });

  const call = async <T>(operation: string, run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof NumbersError) throw error;
      const { kind, code } = kindOf(error);
      const suffix = code === undefined ? '' : ` (Twilio code ${code})`;
      opts.log?.(`numbers.twilio ${operation} failed: ${kind}${suffix}`);
      throw new NumbersError(kind, `${MESSAGES[kind]}${suffix}`, code);
    }
  };

  return {
    fetchAccount: () =>
      call('connect', async () => {
        const account = await sdk.api.v2010.accounts(sid).fetch();
        return {
          friendlyName: scrub(account.friendlyName ?? '', [sid, token]),
          type: account.type === 'Full' ? 'Full' : 'Trial',
          status: account.status,
        };
      }),

    searchNumbers: (country, { tollFree, limit, ...q }) =>
      call('search', async () => {
        const offered = sdk.availablePhoneNumbers(country);
        const list = { ...q, voiceEnabled: true, limit, pageSize: limit };
        const rows = tollFree ? await offered.tollFree.list(list) : await offered.local.list(list);
        return rows.map((row) => {
          // The API writes SMS in capitals; the SDK passes the object on as it came.
          const can = row.capabilities as { voice?: boolean; sms?: boolean; SMS?: boolean } | undefined;
          const sms = can?.SMS ?? can?.sms;
          const out: TwilioAvailableRecord = { phoneNumber: row.phoneNumber, voice: can?.voice === true };
          if (row.locality) out.locality = row.locality;
          if (row.region) out.region = row.region;
          if (typeof sms === 'boolean') out.sms = sms;
          if (row.addressRequirements) out.addressRequirements = row.addressRequirements;
          return out;
        });
      }),

    fetchPricing: (country) =>
      call('pricing', async () => {
        const pricing = await sdk.pricing.v1.phoneNumbers.countries(country).fetch();
        if (!pricing.priceUnit || !Array.isArray(pricing.phoneNumberPrices)) return undefined;
        return {
          priceUnit: pricing.priceUnit,
          prices: pricing.phoneNumberPrices.map((p) => {
            const row = p as {
              numberType?: unknown;
              number_type?: unknown;
              basePrice?: unknown;
              base_price?: unknown;
              currentPrice?: unknown;
              current_price?: unknown;
            };
            const out: TwilioPriceRecord = { numberType: str(row.numberType ?? row.number_type) ?? '' };
            const base = str(row.basePrice ?? row.base_price);
            const current = str(row.currentPrice ?? row.current_price);
            if (base !== undefined) out.basePrice = base;
            if (current !== undefined) out.currentPrice = current;
            return out;
          }),
        };
      }),

    createIncoming: (phoneNumber) =>
      call('buy', async () => incoming(await sdk.incomingPhoneNumbers.create({ phoneNumber }))),

    listIncoming: () => call('list', async () => (await sdk.incomingPhoneNumbers.list()).map(incoming)),

    fetchIncoming: (numberSid) => call('bind', async () => incoming(await sdk.incomingPhoneNumbers(numberSid).fetch())),

    updateIncoming: (numberSid, u) =>
      call('bind', async () => incoming(await sdk.incomingPhoneNumbers(numberSid).update(u))),

    setCallerIdLookup: (numberSid, on) =>
      call('bind', async () => {
        await sdk.incomingPhoneNumbers(numberSid).update({ voiceCallerIdLookup: on });
      }),

    callerIdLookup: (numberSid) =>
      call('bind', async () => {
        const { voiceCallerIdLookup: on } = await sdk.incomingPhoneNumbers(numberSid).fetch();
        return typeof on === 'boolean' ? on : undefined;
      }),
  };
}
