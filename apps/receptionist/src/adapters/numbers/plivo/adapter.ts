import { createHash } from 'node:crypto';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { z } from 'zod';
import {
  type NumberFilters,
  type NumberNeed,
  type NumberOffer,
  type NumbersAdapter,
  NumbersError,
  type OwnedNumber,
} from '../../../contracts/numbers.js';
import { areaCodesOf, hasAreaCodes, regionOfNumber } from '../../../phone/area-codes.js';
import { checkedQuery } from '../search.js';

const digits = /^[1-9]\d{1,14}$/;
const rate = z.string().regex(/^\d+(\.\d+)?$/);
const row = z.object({
  number: z.string().regex(digits),
  voice_enabled: z.boolean().optional(),
  city: z.string().nullable().optional(),
  type: z.string().nullish(),
  sms_enabled: z.boolean().nullish(),
  monthly_rental_rate: rate.optional(),
  setup_rate: rate.nullish(),
  restriction: z.string().nullish(),
});
const page = z.object({ objects: z.array(row), meta: z.object({ next: z.string().nullish() }).optional() });
const failed = () =>
  new NumbersError('unavailable', 'Plivo could not confirm this operation. Check the account before retrying.');

// How numbers are searched: GET /v1/Account/{auth_id}/PhoneNumber/, read on 25 December 2026 at
// https://www.plivo.com/docs/numbers/phone-numbers. What it takes, and where:
//   country_iso      required
//   pattern          the START of the number after the country code ("415 returns numbers starting with 1415")
//   type             tollfree, local, mobile, national or fixed
//   city             "for local type only"
//   region           a region's name, such as Frankfurt, "for fixed type only"
//   npanxx, lata, rate_center, local_calling_area   the United States and Canada only
//   services, limit (at most 20), offset
// It has no filter for a US state or for digits in the middle of a number. A state is asked through its area codes
// one after the other, and digits are looked for right after the area code first and then in the pages themselves.
const PAGE = 20;
/** How many pages one search reads before it answers; "show more" goes on from there. */
const PAGES_AT_ONCE = 5;
const NEEDS: Readonly<Record<string, NumberNeed>> = {
  'city-address': 'address_in_town',
  'country-address': 'address_in_country',
  'terms-and-conditions': 'terms',
};
export const plivoFilters = (country: string): NumberFilters => ({
  areaCode: true,
  town: true,
  region: hasAreaCodes(country),
  townNeedsRegion: false,
  digits: true,
  tollFree: true,
});

function offerOf(r: z.infer<typeof row>): NumberOffer {
  const e164 = `+${r.number}`;
  const region = regionOfNumber(e164);
  const oneOff = r.setup_rate && Number(r.setup_rate) > 0 ? r.setup_rate : undefined;
  return {
    offerId: e164,
    e164,
    capabilities: { voice: true, ...(typeof r.sms_enabled === 'boolean' ? { sms: r.sms_enabled } : {}) },
    ...(r.city ? { locality: r.city } : {}),
    ...(region === undefined ? {} : { region }),
    ...(r.monthly_rental_rate ? { monthlyPrice: { currency: 'USD', amount: r.monthly_rental_rate } } : {}),
    ...(oneOff === undefined ? {} : { oneOffPrice: { currency: 'USD', amount: oneOff } }),
    // A demand this list does not know is still a demand.
    ...(r.restriction ? { needs: NEEDS[r.restriction] ?? 'papers' } : {}),
  };
}

/** What Plivo says is wrong, as short plain text without keys: the only thing that tells one refusal from another. */
async function reasonOf(response: Response, hide: readonly string[]): Promise<string | undefined> {
  const body: unknown = await response.json().catch(() => undefined);
  const said = (body as { error?: unknown } | null | undefined)?.error;
  const text = typeof said === 'string' ? said : said && typeof said === 'object' ? JSON.stringify(said) : undefined;
  if (text === undefined) return undefined;
  const plain = hide.reduce((all, one) => all.replaceAll(one, '…'), text.replace(/[\p{Cc}<>]/gu, ' '));
  return plain.trim().slice(0, 200) || undefined;
}

export type PlivoNumbers = NumbersAdapter & {
  /** `limits`: how long it rings, and when the phone company cuts the call whatever Cardea does (PANT-3665). */
  dial(from: string, to: string, answer: string, limits?: { ringSeconds: number; cutSeconds: number }): Promise<string>;
};

/** Plivo looks the address up before it takes it, and a new quick tunnel takes some seconds to be found. */
const NEW_ADDRESS_PAUSES_MS = [4000, 6000, 10_000];
const isUnknownAddress = (error: unknown) => error instanceof NumbersError && /\bvalid url\b/i.test(error.message);

export function plivoNumbers(
  id: string,
  token: string,
  sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
): PlivoNumbers {
  if (!/^[a-zA-Z0-9_-]+$/.test(id) || !token) throw new NumbersError('auth', 'Check the Plivo Auth ID and token.');
  const authorization = `Basic ${Buffer.from(`${id}:${token}`).toString('base64')}`;
  async function request<T>(path: string, schema: z.ZodType<T>, body?: Record<string, string>): Promise<T> {
    try {
      const response = await fetch(`https://api.plivo.com/v1/Account/${id}/${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { authorization, 'content-type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) {
        const kind =
          response.status === 401 || response.status === 403
            ? 'auth'
            : response.status === 404
              ? 'not_found'
              : response.status === 429
                ? 'quota'
                : 'unavailable';
        const why = await reasonOf(response, [id, token]);
        throw new NumbersError(
          kind,
          `Plivo returned HTTP ${response.status}${why === undefined ? '. Check the account and number.' : `: ${why}`}`,
        );
      }
      return schema.parse(response.status === 204 ? {} : await response.json());
    } catch (error) {
      if (error instanceof NumbersError) throw error;
      throw failed();
    }
  }
  /** Sends an application's address, and again after a pause while Plivo cannot find that address yet. */
  async function withNewAddress<T>(send: () => Promise<T>): Promise<T> {
    for (const pause of NEW_ADDRESS_PAUSES_MS) {
      try {
        return await send();
      } catch (error) {
        if (!isUnknownAddress(error)) throw error;
        await sleep(pause);
      }
    }
    return send().catch((error: unknown) => {
      if (!isUnknownAddress(error)) throw error;
      throw new NumbersError(
        'unavailable',
        'Plivo cannot find the new address yet. Cardea tries again by itself in a minute.',
      );
    });
  }
  return {
    channelId: 'channel.phone-plivo',
    async dial(from, to, answer, limits) {
      if (!digits.test(from) || !digits.test(to) || !answer.startsWith('https://')) throw failed();
      const result = await request('Call/', z.object({ request_uuid: z.string().uuid() }), {
        from,
        to,
        answer_url: answer,
        answer_method: 'POST',
        machine_detection: 'true',
        machine_detection_url: answer,
        machine_detection_method: 'POST',
        hangup_url: answer,
        hangup_method: 'POST',
        ...(limits && { ring_timeout: String(limits.ringSeconds), time_limit: String(limits.cutSeconds) }),
      });
      return result.request_uuid;
    },
    async connect() {
      const a = await request('', z.object({ account_type: z.string() }));
      return { accountLabel: 'Plivo', trial: /trial/i.test(a.account_type) };
    },
    filters: plivoFilters,
    async search(query) {
      const q = checkedQuery('Plivo', plivoFilters, query);
      const nanp = hasAreaCodes(q.country);
      const ask = async (pattern: string | undefined, offset: number, limit: number) => {
        const type: Record<string, string> = q.tollFree
          ? { type: 'tollfree' }
          : q.exact
            ? {}
            : nanp
              ? { type: 'local', ...(q.town ? { city: q.town.toUpperCase() } : {}) }
              : q.town
                ? { type: 'fixed', region: q.town }
                : {};
        const params = new URLSearchParams({
          country_iso: q.country,
          services: 'voice',
          limit: String(limit),
          offset: String(offset),
          ...type,
          ...(pattern ? { pattern } : {}),
        });
        return request(`PhoneNumber/?${params}`, page);
      };
      if (q.exact) {
        const national = parsePhoneNumberFromString(q.exact)?.nationalNumber ?? q.exact.slice(1);
        const { objects } = await ask(national, 0, q.limit);
        return { offers: objects.filter((r) => r.voice_enabled === true).map(offerOf) };
      }
      const offers = new Map<string, NumberOffer>();
      const add = (r: z.infer<typeof row>) => {
        const offer = offerOf(r);
        const fits =
          r.voice_enabled === true &&
          (q.tollFree || r.type !== 'tollfree') &&
          (q.region === undefined || offer.region === q.region) &&
          (q.digits === undefined || offer.e164.slice(1).includes(q.digits));
        if (fits) offers.set(offer.e164, offer);
      };
      // A state on its own is its area codes in turn; anything else is one list.
      const codes: (string | undefined)[] =
        q.region !== undefined && q.areaCode === undefined && q.town === undefined
          ? areaCodesOf(q.region)
          : [q.areaCode];
      let [at = 0, offset = 0] = (q.from ?? '').split('.').map(Number);
      if (q.digits !== undefined && q.from === undefined) {
        const { objects } = await ask(`${q.areaCode ?? ''}${q.digits}`, 0, q.limit);
        for (const r of objects) add(r);
      }
      const narrowed = q.digits !== undefined || q.region !== undefined;
      for (let asked = 0; asked < PAGES_AT_ONCE && at < codes.length && offers.size < q.limit; asked += 1) {
        const result = await ask(codes[at], offset, narrowed ? PAGE : q.limit);
        let read = 0;
        for (const r of result.objects) {
          if (offers.size === q.limit) break;
          add(r);
          read += 1;
        }
        offset += read;
        if (read === result.objects.length && !result.meta?.next) {
          at += 1;
          offset = 0;
        }
      }
      return { offers: [...offers.values()], ...(at < codes.length ? { next: `${at}.${offset}` } : {}) };
    },
    async list() {
      const owned: OwnedNumber[] = [];
      for (let offset = 0; offset < 10000; offset += 20) {
        const result = await request(`Number/?limit=20&offset=${offset}`, page);
        for (const r of result.objects)
          if (r.voice_enabled !== false) owned.push({ numberId: r.number, e164: `+${r.number}` });
        if (!result.meta?.next) return owned;
      }
      throw failed();
    },
    async buy(offer, confirmation) {
      if (!/^\+[1-9]\d{1,14}$/.test(offer) || confirmation?.e164 !== offer)
        throw new NumbersError('confirmation', 'Type the exact Plivo offer number to confirm.');
      const numberId = offer.slice(1);
      await request(`PhoneNumber/${numberId}/`, z.object({ status: z.literal('fulfilled') }), {}).catch(
        (error: unknown) => {
          // Plivo answers 404 for a number that is taken, and for the keys of a subaccount.
          if (!(error instanceof NumbersError) || error.kind !== 'not_found') throw error;
          throw new NumbersError(
            'not_found',
            'That number is gone: Plivo does not sell it any more. Nothing was bought. If every number says this, use the keys of your main Plivo account, not of a subaccount.',
          );
        },
      );
      return { numberId, e164: offer };
    },
    async bind(numberId, b) {
      if (!digits.test(numberId) || !b.voiceUrl.startsWith('https://'))
        throw new NumbersError('invalid', 'Check the Plivo number and public HTTPS address.');
      const path = `Number/${numberId}/`;
      const current = await request(path, z.object({ application: z.string().nullish() }));
      const app = current.application?.match(/(?:^|\/Application\/)(\d+)\/?$/)?.[1];
      // Stable per route and number, including when the tunnel hostname changes.
      const name =
        'Cardea-' +
        createHash('sha256')
          .update(numberId + new URL(b.voiceUrl).pathname)
          .digest('hex')
          .slice(0, 24);
      const settings = {
        answer_url: b.voiceUrl,
        answer_method: 'POST',
        ...(b.statusUrl ? { hangup_url: b.statusUrl, hangup_method: 'POST' } : {}),
      };
      if (app) {
        const appPath = `Application/${app}/`;
        const active = await request(appPath, z.record(z.string(), z.unknown()));
        if (active.app_name === name) {
          if (!Object.entries(settings).every(([k, v]) => active[k] === v))
            await withNewAddress(() => request(appPath, z.unknown(), settings));
          return;
        }
      }
      const created = await withNewAddress(() =>
        request('Application/', z.object({ app_id: z.string().regex(/^\d+$/) }), { app_name: name, ...settings }),
      );
      await request(path, z.unknown(), { app_id: created.app_id });
    },
    // Update an Account Phone Number takes `cnam_lookup` (`enabled` or `disabled`, US numbers only); the voice
    // callbacks of the number then carry `cnam_lookup_result` (PANT-3641).
    async nameLookup(numberId, on) {
      if (!digits.test(numberId)) throw new NumbersError('invalid', 'Check the Plivo number.');
      await request(`Number/${numberId}/`, z.unknown(), { cnam_lookup: on ? 'enabled' : 'disabled' });
    },
  };
}
