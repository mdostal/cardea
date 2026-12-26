import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  type NumberFilters,
  type NumberOffer,
  type NumbersAdapter,
  NumbersError,
  type OwnedNumber,
} from '../../../contracts/numbers.js';
import { hasAreaCodes, regionOfNumber } from '../../../phone/area-codes.js';
import { checkedQuery, pageBySize } from '../search.js';

const e164 = /^\+[1-9]\d{1,14}$/;
const id = /^\d{1,30}$/;
const offers = z.object({
  data: z.array(
    z.object({
      phone_number: z.string(),
      region_information: z.array(z.object({ region_type: z.string(), region_name: z.string() })).nullish(),
      cost_information: z
        .object({
          monthly_cost: z.string().regex(/^\d+(\.\d+)?$/),
          upfront_cost: z.string().nullish(),
          currency: z.string().regex(/^[A-Z]{3}$/),
        })
        .nullish(),
      features: z.array(z.object({ name: z.string() })).nullish(),
    }),
  ),
});
const number = z.object({ id: z.string().regex(id), phone_number: z.string(), connection_id: z.string().nullish() });
const numbers = z.object({ data: z.array(number), meta: z.object({ total_pages: z.number().int() }).nullish() });
const app = z.object({
  id: z.string().regex(id),
  friendly_name: z.string().nullish(),
  voice_url: z.string().nullish(),
  voice_method: z.string().nullish(),
  status_callback: z.string().nullish(),
});
const failed = () =>
  new NumbersError('unavailable', 'Telnyx could not confirm this operation. Check the account before retrying.');

// GET /v2/available_phone_numbers, read on 25 December 2026 at
// https://developers.telnyx.com/api-reference/phone-number-search/list-available-phone-numbers:
// national_destination_code (the area code), locality (the town), administrative_area ("a particular US state or CA
// province"), phone_number[contains], phone_number_type, features and limit (at most 500). There is no page, and
// the answer does not say whether a number needs papers.
export const telnyxFilters = (country: string): NumberFilters => ({
  areaCode: true,
  town: true,
  region: hasAreaCodes(country),
  townNeedsRegion: false,
  digits: true,
  tollFree: true,
});

/** Telnyx API v2: numbers are bought with a number order and bound through a TeXML application. */
export function telnyxNumbers(apiKey: string): NumbersAdapter {
  if (!apiKey || /\s/.test(apiKey)) throw new NumbersError('auth', 'Check the Telnyx API key.');
  async function request<T>(path: string, schema: z.ZodType<T>, method = 'GET', body?: object): Promise<T> {
    try {
      const response = await fetch(`https://api.telnyx.com/v2/${path}`, {
        method,
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) {
        const code = response.status;
        throw new NumbersError(
          code === 401 || code === 403 ? 'auth' : code === 404 ? 'not_found' : code === 429 ? 'quota' : 'unavailable',
          `Telnyx returned HTTP ${code}. Check the account and number.`,
        );
      }
      return schema.parse(await response.json());
    } catch (error) {
      if (error instanceof NumbersError) throw error;
      throw failed();
    }
  }
  const owned = async (filter?: string) => {
    const rows: z.infer<typeof number>[] = [];
    for (let page = 1; page <= 100; page++) {
      const query = new URLSearchParams({ 'page[number]': String(page), 'page[size]': '250' });
      if (filter) query.set('filter[phone_number]', filter);
      const result = await request(`phone_numbers?${query}`, numbers);
      rows.push(...result.data);
      if (page >= (result.meta?.total_pages ?? 1)) return rows;
    }
    throw failed();
  };
  const application = async (connection: string | null | undefined) => {
    if (!connection || !id.test(connection)) return;
    try {
      return (await request(`texml_applications/${connection}`, z.object({ data: app }))).data;
    } catch (error) {
      // The number is on another kind of connection (a SIP trunk, Call Control): not one of ours.
      if (error instanceof NumbersError && error.kind === 'not_found') return;
      throw error;
    }
  };
  return {
    channelId: 'channel.phone-telnyx',
    async connect() {
      await request('balance', z.object({ data: z.object({ currency: z.string() }) }));
      // Telnyx reports no trial flag; the account's tier shows in the portal only.
      return { accountLabel: 'Telnyx', trial: false };
    },
    filters: telnyxFilters,
    async search(query) {
      const q = checkedQuery('Telnyx', telnyxFilters, query);
      const type = q.tollFree ? 'toll_free' : hasAreaCodes(q.country) && q.exact === undefined ? 'local' : undefined;
      const contains = q.digits ?? q.exact?.slice(1);
      return pageBySize(
        q,
        async (size) => {
          const params = new URLSearchParams({
            'filter[country_code]': q.country,
            'filter[features]': 'voice',
            'filter[limit]': String(size),
            ...(type ? { 'filter[phone_number_type]': type } : {}),
            ...(q.areaCode ? { 'filter[national_destination_code]': q.areaCode } : {}),
            ...(q.town ? { 'filter[locality]': q.town } : {}),
            ...(q.region ? { 'filter[administrative_area]': q.region } : {}),
            ...(contains ? { 'filter[phone_number][contains]': contains } : {}),
          });
          const result = await request(`available_phone_numbers?${params}`, offers);
          return result.data
            .filter((r) => e164.test(r.phone_number) && r.features?.some((f) => f.name === 'voice'))
            .map((r): NumberOffer => {
              const locality = r.region_information?.find((x) => x.region_type === 'rate_center')?.region_name;
              const region = regionOfNumber(r.phone_number);
              const cost = r.cost_information;
              const oneOff = cost?.upfront_cost ?? '';
              return {
                offerId: r.phone_number,
                e164: r.phone_number,
                capabilities: { voice: true, sms: r.features?.some((f) => f.name === 'sms') === true },
                ...(locality ? { locality } : {}),
                ...(region ? { region } : {}),
                ...(cost ? { monthlyPrice: { amount: cost.monthly_cost, currency: cost.currency } } : {}),
                ...(cost && /^\d+(\.\d+)?$/.test(oneOff) && Number(oneOff) > 0
                  ? { oneOffPrice: { amount: oneOff, currency: cost.currency } }
                  : {}),
              };
            });
        },
        { most: 500 },
      );
    },
    async list() {
      const rows = await owned();
      const apps = new Map<string, string | undefined>();
      const result: OwnedNumber[] = [];
      for (const row of rows) {
        if (!e164.test(row.phone_number)) continue;
        const connection = row.connection_id ?? '';
        if (connection && !apps.has(connection))
          apps.set(connection, (await application(connection))?.voice_url ?? undefined);
        const boundTo = apps.get(connection);
        result.push({ numberId: row.id, e164: row.phone_number, ...(boundTo ? { boundTo } : {}) });
      }
      return result;
    },
    async buy(offer, confirmation) {
      if (!e164.test(offer) || confirmation?.e164 !== offer)
        throw new NumbersError('confirmation', 'Type the exact Telnyx offer number to confirm.');
      const order = await request(
        'number_orders',
        z.object({ data: z.object({ status: z.enum(['pending', 'success', 'failure']) }) }),
        'POST',
        { phone_numbers: [{ phone_number: offer }] },
      );
      if (order.data.status === 'failure')
        throw new NumbersError('unavailable', 'Telnyx refused the order. Check the account before retrying.');
      const bought = (await owned(offer)).find((r) => r.phone_number === offer);
      if (!bought)
        throw new NumbersError(
          'unavailable',
          'Telnyx took the order but the number is not active yet. Choose it from the owned numbers shortly; do not buy it again.',
        );
      return { numberId: bought.id, e164: offer };
    },
    async bind(numberId, b) {
      if (!id.test(numberId)) throw new NumbersError('not_found', 'Telnyx has no number with that id.');
      if (!b.voiceUrl.startsWith('https://') || (b.statusUrl && !b.statusUrl.startsWith('https://')))
        throw new NumbersError('invalid', 'Use the public HTTPS address for the Telnyx number.');
      const path = `phone_numbers/${numberId}`;
      const current = await request(path, z.object({ data: number }));
      // Stable per route and number, including when the tunnel hostname changes.
      const name = `Cardea-${createHash('sha256')
        .update(numberId + new URL(b.voiceUrl).pathname)
        .digest('hex')
        .slice(0, 24)}`;
      const settings = {
        voice_url: b.voiceUrl,
        voice_method: 'post',
        ...(b.statusUrl ? { status_callback: b.statusUrl, status_callback_method: 'post' } : {}),
      };
      const same = (a: z.infer<typeof app>) =>
        a.voice_url === settings.voice_url &&
        a.voice_method === 'post' &&
        (!b.statusUrl || a.status_callback === b.statusUrl);
      let target = await application(current.data.connection_id);
      if (target?.friendly_name !== name) {
        const query = new URLSearchParams({ 'filter[friendly_name]': name });
        target = (await request(`texml_applications?${query}`, z.object({ data: z.array(app) }))).data.find(
          (a) => a.friendly_name === name,
        );
      }
      if (!target)
        target = (
          await request('texml_applications', z.object({ data: app }), 'POST', { friendly_name: name, ...settings })
        ).data;
      else if (!same(target)) await request(`texml_applications/${target.id}`, z.unknown(), 'PATCH', settings);
      if (current.data.connection_id !== target.id)
        await request(path, z.unknown(), 'PATCH', { connection_id: target.id });
    },
  };
}
