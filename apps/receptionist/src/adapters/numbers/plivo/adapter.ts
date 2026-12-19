import { createHash } from 'node:crypto';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { z } from 'zod';
import { NUMBERS_SEARCH_CAP, type NumbersAdapter, NumbersError, type OwnedNumber } from '../../../contracts/numbers.js';

const digits = /^[1-9]\d{1,14}$/;
const row = z.object({
  number: z.string().regex(digits),
  voice_enabled: z.boolean().optional(),
  city: z.string().nullable().optional(),
  monthly_rental_rate: z
    .string()
    .regex(/^\d+(\.\d+)?$/)
    .optional(),
});
const page = z.object({ objects: z.array(row), meta: z.object({ next: z.string().nullish() }).optional() });
const failed = () =>
  new NumbersError('unavailable', 'Plivo could not confirm this operation. Check the account before retrying.');
export type PlivoNumbers = NumbersAdapter & {
  dial(from: string, to: string, answer: string): Promise<string>;
};
export function plivoNumbers(id: string, token: string): PlivoNumbers {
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
        throw new NumbersError(kind, `Plivo returned HTTP ${response.status}. Check the account and number.`);
      }
      return schema.parse(response.status === 204 ? {} : await response.json());
    } catch (error) {
      if (error instanceof NumbersError) throw error;
      throw failed();
    }
  }
  return {
    channelId: 'channel.phone-plivo',
    async dial(from, to, answer) {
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
      });
      return result.request_uuid;
    },
    async connect() {
      const a = await request('', z.object({ account_type: z.string() }));
      return { accountLabel: 'Plivo', trial: /trial/i.test(a.account_type) };
    },
    async search(q) {
      const country = q.country.toUpperCase();
      if (
        !/^[A-Z]{2}$/.test(country) ||
        (q.areaCode !== undefined && !/^\d{2,5}$/.test(q.areaCode)) ||
        (q.contains !== undefined && !/^\+?\d{1,15}$/.test(q.contains))
      )
        throw new NumbersError('invalid', 'Use a country code and numeric search pattern.');
      const limit = Math.min(NUMBERS_SEARCH_CAP, Math.max(1, Math.floor(q.limit) || 1));
      const pattern =
        (q.contains?.startsWith('+') ? parsePhoneNumberFromString(q.contains)?.nationalNumber : undefined) ??
        q.contains?.replace(/^\+/, '') ??
        q.areaCode;
      const params = new URLSearchParams({
        country_iso: country,
        services: 'voice',
        limit: String(limit),
        ...(pattern ? { pattern } : {}),
      });
      const result = await request(`PhoneNumber/?${params}`, page);
      return result.objects
        .filter((r) => r.voice_enabled === true)
        .slice(0, limit)
        .map((r) => ({
          offerId: `+${r.number}`,
          e164: `+${r.number}`,
          capabilities: { voice: true },
          ...(r.city ? { locality: r.city } : {}),
          ...(r.monthly_rental_rate ? { monthlyPrice: { currency: 'USD', amount: r.monthly_rental_rate } } : {}),
        }));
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
      await request(`PhoneNumber/${numberId}/`, z.object({ status: z.literal('fulfilled') }), {});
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
            await request(appPath, z.unknown(), settings);
          return;
        }
      }
      const created = await request('Application/', z.object({ app_id: z.string().regex(/^\d+$/) }), {
        app_name: name,
        ...settings,
      });
      await request(path, z.unknown(), { app_id: created.app_id });
    },
  };
}
