import { z } from 'zod';
import { NUMBERS_SEARCH_CAP, type NumbersAdapter, NumbersError, type OwnedNumber } from '../../../contracts/numbers.js';
import type { SinchVoice } from '../../channel/phone-sinch/protocol.js';

export interface SinchKeys {
  projectId: string;
  keyId: string;
  keySecret: string;
  /** The Voice API v2 service the number is attached to; it signs the webhooks. */
  serviceId: string;
}

const E164 = /^\+[1-9]\d{1,14}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMBERS = 'https://numbers.api.sinch.com/v1/projects';
const VOICE = 'https://voice.api.sinch.com/v2/projects';
const money = z.object({ currencyCode: z.string().regex(/^[A-Z]{3}$/), amount: z.string() }).optional();
const available = z.object({
  availableNumbers: z
    .array(z.object({ phoneNumber: z.string(), capability: z.array(z.string()).optional(), monthlyPrice: money }))
    .optional(),
});
const active = z.object({
  phoneNumber: z.string(),
  capability: z.array(z.string()).optional(),
  voiceConfiguration: z.object({ type: z.string().optional(), appId: z.string().nullish() }).nullish(),
});
const activePage = z.object({ activeNumbers: z.array(active).optional(), nextPageToken: z.string().nullish() });
const service = z.object({
  serviceSecret: z.string().optional(),
  callBehavior: z.object({ type: z.string(), webhook: z.object({ url: z.string() }).nullish() }).nullish(),
});
const failed = () =>
  new NumbersError('unavailable', 'Sinch could not confirm this operation. Check the project before retrying.');

export type SinchNumbers = NumbersAdapter & SinchVoice;

/**
 * Numbers on Sinch (Numbers API v1), and the Voice API v2 calls the phone channel needs. A number
 * is bound by pointing the Voice service's webhook at the line and attaching the number to the
 * service. Sinch publishes no US prices, so an offer shows a price only when Sinch returns one.
 */
export function sinchNumbers(keys: SinchKeys, fetcher: typeof fetch = fetch): SinchNumbers {
  if (
    !UUID.test(keys.projectId) ||
    !UUID.test(keys.serviceId) ||
    !/^[A-Za-z0-9-]+$/.test(keys.keyId) ||
    !keys.keySecret
  )
    throw new NumbersError('auth', 'Check the Sinch project ID, access key and Voice service ID.');
  const authorization = `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64')}`;
  const numbersBase = `${NUMBERS}/${keys.projectId}`;
  const servicePath = `${VOICE}/${keys.projectId}/services/${keys.serviceId}`;
  let secret: Promise<string | undefined> | undefined;

  async function request<T>(url: string, schema: z.ZodType<T>, method = 'GET', body?: object): Promise<T> {
    try {
      const response = await fetcher(url, {
        method,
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
        throw new NumbersError(kind, `Sinch returned HTTP ${response.status}. Check the project and number.`);
      }
      const text = await response.text();
      return schema.parse(text ? JSON.parse(text) : {});
    } catch (error) {
      if (error instanceof NumbersError) throw error;
      throw failed();
    }
  }
  const number = (e164: string) => `${numbersBase}/activeNumbers/${encodeURIComponent(e164)}`;
  const voice = (r: { capability?: string[] }) => !r.capability || r.capability.includes('VOICE');

  return {
    channelId: 'channel.phone-sinch',
    serviceId: keys.serviceId,
    serviceSecret() {
      secret ??= request(servicePath, service).then(
        (s) => s.serviceSecret,
        () => {
          secret = undefined;
          return undefined;
        },
      );
      return secret;
    },
    async patchCall(sessionId, callName, commands) {
      if (!/^[0-9A-Za-z]{26}$/.test(sessionId) || !/^[a-z]{1,32}$/.test(callName)) return false;
      try {
        await request(`${VOICE}/${keys.projectId}/sessions/${sessionId}/calls/${callName}`, z.unknown(), 'PATCH', {
          commands,
        });
        return true;
      } catch {
        return false;
      }
    },
    async connect() {
      await request(servicePath, service);
      // Sinch has no trial flag on the project; a trial account shows in its dashboard only.
      return { accountLabel: 'Sinch', trial: false };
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
      const params = new URLSearchParams({
        regionCode: country,
        type: 'LOCAL',
        capabilities: 'VOICE',
        size: String(limit),
      });
      if (q.contains) {
        params.set('numberPattern.pattern', q.contains);
        params.set('numberPattern.searchPattern', q.contains.startsWith('+') ? 'START' : 'CONTAINS');
      } else if (q.areaCode && country === 'US') {
        params.set('numberPattern.pattern', `+1${q.areaCode}`);
        params.set('numberPattern.searchPattern', 'START');
      }
      const result = await request(`${numbersBase}/availableNumbers?${params}`, available);
      return (result.availableNumbers ?? [])
        .filter((r) => E164.test(r.phoneNumber) && voice(r))
        .slice(0, limit)
        .map((r) => ({
          offerId: r.phoneNumber,
          e164: r.phoneNumber,
          capabilities: { voice: true },
          ...(r.monthlyPrice && /^\d+(\.\d+)?$/.test(r.monthlyPrice.amount)
            ? { monthlyPrice: { currency: r.monthlyPrice.currencyCode, amount: r.monthlyPrice.amount } }
            : {}),
        }));
    },
    async list() {
      const owned: OwnedNumber[] = [];
      let token: string | undefined;
      for (let page = 0; page < 100; page++) {
        const params = new URLSearchParams({ regionCode: 'US', type: 'LOCAL', pageSize: '100' });
        if (token) params.set('pageToken', token);
        const result = await request(`${numbersBase}/activeNumbers?${params}`, activePage);
        for (const r of result.activeNumbers ?? [])
          if (E164.test(r.phoneNumber) && voice(r)) owned.push(withBinding(r));
        token = result.nextPageToken || undefined;
        if (!token) return bound(owned);
      }
      throw failed();
    },
    async buy(offer, confirmation) {
      if (!E164.test(offer) || confirmation?.e164 !== offer)
        throw new NumbersError('confirmation', 'Type the exact Sinch offer number to confirm.');
      const rented = await request(
        `${numbersBase}/availableNumbers/${encodeURIComponent(offer)}:rent`,
        active,
        'POST',
        { voiceConfiguration: { type: 'RTC', appId: keys.serviceId } },
      );
      if (rented.phoneNumber !== offer) throw failed();
      return { numberId: offer, e164: offer };
    },
    async bind(numberId, b) {
      if (!E164.test(numberId)) throw new NumbersError('not_found', 'Sinch has no such number in this project.');
      if (!b.voiceUrl.startsWith('https://'))
        throw new NumbersError('invalid', 'Check the Sinch number and public HTTPS address.');
      const current = await request(number(numberId), active);
      const now = await request(servicePath, service);
      if (now.callBehavior?.type !== 'WEBHOOK' || now.callBehavior.webhook?.url !== b.voiceUrl)
        await request(servicePath, z.unknown(), 'PATCH', {
          callBehavior: { type: 'WEBHOOK', webhook: { url: b.voiceUrl } },
        });
      if (current.voiceConfiguration?.type !== 'RTC' || current.voiceConfiguration.appId !== keys.serviceId)
        await request(number(numberId), z.unknown(), 'PATCH', {
          voiceConfiguration: { type: 'RTC', appId: keys.serviceId },
        });
    },
  };

  function withBinding(r: z.infer<typeof active>): OwnedNumber & { service?: boolean } {
    return {
      numberId: r.phoneNumber,
      e164: r.phoneNumber,
      ...(r.voiceConfiguration?.appId === keys.serviceId ? { service: true } : {}),
    };
  }
  /** Numbers on the service answer at the service's webhook. */
  async function bound(owned: (OwnedNumber & { service?: boolean })[]): Promise<OwnedNumber[]> {
    const url = owned.some((o) => o.service)
      ? (await request(servicePath, service)).callBehavior?.webhook?.url
      : undefined;
    return owned.map(({ service: on, ...o }) => (on && url ? { ...o, boundTo: url } : o));
  }
}
