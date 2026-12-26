import { z } from 'zod';
import { type NumberFilters, NumbersError } from '../../../contracts/numbers.js';
import { hasAreaCodes } from '../../../phone/area-codes.js';
import { createTwilioNumbers } from '../twilio/adapter.js';

const incoming = z
  .object({
    sid: z.string().regex(/^[\w-]+$/),
    phone_number: z.string().regex(/^\+[1-9]\d{1,14}$/),
    voice_url: z.string().nullish(),
    voice_method: z.string().nullish(),
    status_callback: z.string().nullish(),
  })
  .transform((r) => ({
    sid: r.sid,
    phoneNumber: r.phone_number,
    ...(r.voice_url && { voiceUrl: r.voice_url }),
    ...(r.voice_method && { voiceMethod: r.voice_method }),
    ...(r.status_callback && { statusCallback: r.status_callback }),
  }));
const available = z.object({
  available_phone_numbers: z.array(
    z.object({
      phone_number: z.string(),
      locality: z.string().nullish(),
      rate_center: z.string().nullish(),
      region: z.string().nullish(),
      capabilities: z.object({ voice: z.boolean(), SMS: z.boolean().optional() }),
    }),
  ),
});
const owned = z.object({ incoming_phone_numbers: z.array(incoming), next_page_uri: z.string().nullish() });
const numbers = '/IncomingPhoneNumbers';
function resource(id: string) {
  if (!/^[\w-]+$/.test(id)) throw new NumbersError('invalid', 'Invalid SignalWire number ID.');
  return `${numbers}/${id}`;
}

// GET .../AvailablePhoneNumbers/{cc}/Local and /TollFree, read on 25 December 2026 at
// https://signalwire.com/docs/compatibility-api/rest/available-phone-numbers/search-local-available-phone-numbers and
// .../search-toll-free-available-phone-numbers: AreaCode (the United States and Canada), Contains, InRegion (a
// two-letter state or province) and InLocality, which "requires InRegion to also be set". One request answers up to 100
// numbers and there is no page; PageSize and VoiceEnabled have no effect. The town of a number is always null, so its
// rate center stands in for it.
export const signalWireFilters = (country: string): NumberFilters => ({
  areaCode: hasAreaCodes(country),
  town: hasAreaCodes(country),
  region: hasAreaCodes(country),
  townNeedsRegion: true,
  digits: true,
  tollFree: true,
});

// Use the Compatibility API so validation, typed confirmation and idempotent binding stay shared.
export function signalWireNumbers(space: string, project: string, token: string) {
  const root = `https://${space}.signalwire.com/api/laml/2010-04-01/Accounts/${project}`;
  async function request<T>(path: string, schema: z.ZodType<T>, form?: Record<string, string>) {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/i.test(space) || !/^[\w-]+$/.test(project) || !token)
      throw new NumbersError('auth', 'Check the SignalWire Space name, project ID and API token.');
    try {
      const response = await fetch(root + path, {
        headers: { Authorization: `Basic ${Buffer.from(`${project}:${token}`).toString('base64')}` },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        ...(form && { method: 'POST', body: new URLSearchParams(form) }),
      });
      if (!response.ok) {
        const code = response.status;
        throw new NumbersError(
          code === 401 || code === 403 ? 'auth' : code === 404 ? 'not_found' : code === 429 ? 'quota' : 'unavailable',
          `SignalWire returned HTTP ${code}.`,
        );
      }
      return schema.parse(await response.json());
    } catch (error) {
      if (error instanceof NumbersError) throw error;
      throw new NumbersError(
        'unavailable',
        'Could not verify the SignalWire response. Check owned numbers before retrying a purchase.',
      );
    }
  }
  const adapter = createTwilioNumbers(
    {
      async fetchAccount() {
        const account = await request('', z.object({ type: z.string(), status: z.string() }));
        return {
          friendlyName: 'SignalWire',
          type: account.type.toLowerCase() === 'full' ? 'Full' : 'Trial',
          status: account.status,
        };
      },
      async searchNumbers(country, q) {
        const query = new URLSearchParams();
        if (q.areaCode !== undefined) query.set('AreaCode', String(q.areaCode));
        if (q.contains) query.set('Contains', q.contains.replace(/^\+/, ''));
        if (q.inRegion) query.set('InRegion', q.inRegion);
        if (q.inLocality) query.set('InLocality', q.inLocality);
        const kind = q.tollFree ? 'TollFree' : 'Local';
        const result = await request(`/AvailablePhoneNumbers/${country}/${kind}?${query}`, available);
        return result.available_phone_numbers.map((row) => {
          const locality = row.locality || row.rate_center;
          return {
            phoneNumber: row.phone_number,
            voice: row.capabilities.voice,
            ...(row.capabilities.SMS === undefined ? {} : { sms: row.capabilities.SMS }),
            ...(locality ? { locality } : {}),
            ...(row.region ? { region: row.region } : {}),
          };
        });
      },
      async fetchPricing() {
        return undefined;
      },
      createIncoming: (phone) => request(numbers, incoming, { PhoneNumber: phone }),
      async listIncoming() {
        const rows = [];
        for (let page = 0; page < 100; page++) {
          const result = await request(`${numbers}?Page=${page}`, owned);
          rows.push(...result.incoming_phone_numbers);
          if (!result.next_page_uri) return rows;
        }
        throw new NumbersError('unavailable', 'Too many pages of SignalWire numbers.');
      },
      fetchIncoming: (id) => request(resource(id), incoming),
      updateIncoming: (id, u) =>
        request(resource(id), incoming, {
          VoiceUrl: u.voiceUrl,
          VoiceMethod: u.voiceMethod,
          ...(u.statusCallback && { StatusCallback: u.statusCallback, StatusCallbackMethod: 'POST' }),
        }),
    },
    { name: 'SignalWire', filters: signalWireFilters, most: 100 },
  );
  return { ...adapter, channelId: 'channel.phone-signalwire' };
}
