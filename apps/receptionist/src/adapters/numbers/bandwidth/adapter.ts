// Bandwidth's Numbers API (PANT-3026). Checked on 2026-12-21 against https://dev.bandwidth.com/docs/:
//   account/credentials (OAuth2 client credentials; Basic API users ended 2 Dec 2026)
//   numbers/guides/searchingForNumbers and spec/numbers.yml (GET availableNumbers, read again on 25 December 2026):
//     areaCode, state (two letters), city ("state becomes a required parameter"), npaNxx, zip, rateCenter,
//     localVanity (4 to 7 characters "anywhere in last 7 number digits", with state or areaCode but not city),
//     tollFreeWildCardPattern (8**), quantity (at most 5000), enableTNDetail (town and state) and LCA, which adds
//     numbers near the ones asked for unless it is false. No page, and no word on text messages.
//   numbers/guides/orderingNumbers (POST orders, Order with SiteId and PeerId; GET orders/{id})
//   account/applications (Voice-V2 applications: CallInitiatedCallbackUrl, CallbackCreds)
//   account/programmatic-setup (a location's origination settings name its Voice-V2 application)
// Every body is XML. Bandwidth sells US numbers and publishes no prices, so no offer carries one.
import {
  type NumberFilters,
  type NumberOffer,
  type NumbersAdapter,
  NumbersError,
  type OwnedNumber,
} from '../../../contracts/numbers.js';
import { regionOfNumber } from '../../../phone/area-codes.js';
import { CALLBACK_USER, callbackPassword } from '../../channel/phone-bandwidth/protocol.js';
import { checkedQuery, pageBySize } from '../search.js';

export const BANDWIDTH_API = 'https://api.bandwidth.com/api';
export interface BandwidthAccount {
  accountId: string;
  clientId: string;
  clientSecret: string;
  /** The sub-account (site) and location (SIP peer) numbers are ordered into. */
  subAccountId: string;
  locationId: string;
}

const e164 = /^\+1[2-9]\d{9}$/;
const ten = /^[2-9]\d{9}$/;
const decode = (text: string) =>
  text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
const xmlText = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
/** Every text value of `tag` in a flat XML document. */
const all = (xml: string, tag: string) =>
  [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map((m) => decode(m[1] ?? '').trim());
const one = (xml: string, tag: string) => all(xml, tag)[0];
/** A national ten-digit number as E.164, or undefined. */
const international = (number: string) => {
  const digits = number.replace(/^\+?1(?=\d{10}$)/, '');
  return ten.test(digits) ? `+1${digits}` : undefined;
};
const failed = () =>
  new NumbersError('unavailable', 'Bandwidth could not confirm this operation. Check the account before retrying.');

export const bandwidthFilters = (country: string): NumberFilters => {
  const us = country === 'US';
  return { areaCode: us, town: us, region: us, townNeedsRegion: true, digits: us, tollFree: us };
};

/** Bandwidth's account API with OAuth2 client credentials; numbers are ordered into one location. */
export function bandwidthNumbers(account: BandwidthAccount): NumbersAdapter {
  const { accountId, clientId, clientSecret, subAccountId, locationId } = account;
  if (![accountId, subAccountId, locationId].every((v) => /^[\w-]{1,64}$/.test(v)) || !clientId || !clientSecret)
    throw new NumbersError('auth', 'Check the Bandwidth account, client and location ids.');
  const password = callbackPassword(clientSecret) ?? '';
  let token: { value: string; until: number } | undefined;
  async function bearer() {
    if (token && token.until > Date.now()) return token.value;
    const response = await fetch(`${BANDWIDTH_API}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 400 || response.status === 401 || response.status === 403)
      throw new NumbersError('auth', 'Bandwidth refused the client id and secret.');
    if (!response.ok) throw failed();
    const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== 'string' || !body.access_token) throw failed();
    const seconds = typeof body.expires_in === 'number' ? body.expires_in : 3600;
    token = { value: body.access_token, until: Date.now() + Math.max(0, seconds - 60) * 1000 };
    return token.value;
  }
  async function request(path: string, method = 'GET', body?: string): Promise<string> {
    try {
      const response = await fetch(`${BANDWIDTH_API}/accounts/${accountId}/${path}`, {
        method,
        headers: {
          authorization: `Bearer ${await bearer()}`,
          accept: 'application/xml',
          ...(body ? { 'content-type': 'application/xml' } : {}),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        ...(body ? { body } : {}),
      });
      if (!response.ok) {
        const code = response.status;
        throw new NumbersError(
          code === 401 || code === 403
            ? 'auth'
            : code === 404
              ? 'not_found'
              : code === 429
                ? 'quota'
                : code === 400
                  ? 'invalid'
                  : 'unavailable',
          code === 400
            ? 'Bandwidth refused the request. A number search needs an area code; check the account ids.'
            : `Bandwidth returned HTTP ${code}. Check the account and number.`,
        );
      }
      return await response.text();
    } catch (error) {
      if (error instanceof NumbersError) throw error;
      throw failed();
    }
  }
  const location = `sites/${subAccountId}/sippeers/${locationId}`;
  /** The numbers in the location, in E.164. */
  const owned = async () =>
    [...all(await request(`${location}/tns`), 'FullNumber')].flatMap((n) => international(n) ?? []);
  /** The Voice-V2 application the location sends its calls to, if any. */
  const application = async () => {
    const settings = await request(`${location}/products/origination/settings`).catch((error: unknown) => {
      if (error instanceof NumbersError && error.kind === 'not_found') return '';
      throw error;
    });
    const id = one(settings, 'HttpVoiceV2AppId');
    if (!id || !/^[\w-]{1,64}$/.test(id)) return;
    const app = await request(`applications/${id}`);
    return {
      id,
      voiceUrl: one(app, 'CallInitiatedCallbackUrl'),
      statusUrl: one(app, 'CallStatusCallbackUrl'),
      user: one(app, 'UserId'),
    };
  };
  return {
    channelId: 'channel.phone-bandwidth',
    pricesOnRequest: true,
    async connect() {
      await request(location);
      // Bandwidth has no trial accounts; a new account is set up with its sales team.
      return { accountLabel: 'Bandwidth', trial: false };
    },
    filters: bandwidthFilters,
    async search(query) {
      if (query.country.toUpperCase() !== 'US')
        throw new NumbersError('invalid', 'Bandwidth sells numbers in the US only.');
      const q = checkedQuery('Bandwidth', bandwidthFilters, query);
      if (q.areaCode !== undefined && !/^[2-9]\d{2}$/.test(q.areaCode))
        throw new NumbersError('invalid', 'A US area code has three digits.');
      const exact = q.exact?.replace(/^\+1?/, '');
      const { digits } = q;
      const params = new URLSearchParams({ enableTNDetail: 'true' });
      const vanity = digits !== undefined && /^\d{4,7}$/.test(digits) && !q.town && !q.tollFree;
      if (exact !== undefined && q.tollFree) params.set('tollFreeVanity', exact.slice(3));
      else if (exact !== undefined && exact.length >= 6) params.set('npaNxx', exact.slice(0, 6));
      else if (exact !== undefined && exact.length >= 3) params.set('areaCode', exact.slice(0, 3));
      else if (q.tollFree) params.set('tollFreeWildCardPattern', '8**');
      else {
        if (q.areaCode) params.set('areaCode', q.areaCode);
        if (q.region) params.set('state', q.region);
        if (q.town) params.set('city', q.town);
        if (vanity) params.set('localVanity', digits);
      }
      if (!q.tollFree) params.set('LCA', 'false');
      const keep =
        exact !== undefined
          ? (offer: NumberOffer) => offer.e164.slice(2).startsWith(exact)
          : digits !== undefined && !vanity
            ? (offer: NumberOffer) => offer.e164.slice(1).includes(digits)
            : undefined;
      return pageBySize(
        q,
        async (size) => {
          params.set('quantity', String(size));
          const xml = await request(`availableNumbers?${params}`);
          const details = xml.match(/<TelephoneNumberDetail>[\s\S]*?<\/TelephoneNumberDetail>/g);
          const rows = details
            ? details.map((d) => ({ number: one(d, 'FullNumber') ?? '', town: one(d, 'City'), state: one(d, 'State') }))
            : all(xml, 'TelephoneNumber').map((number) => ({ number, town: undefined, state: undefined }));
          const found = new Map<string, NumberOffer>();
          for (const { number, town, state } of rows) {
            const e164 = international(number);
            if (e164 === undefined) continue;
            const region = state && /^[A-Z]{2}$/.test(state) ? state : regionOfNumber(e164);
            found.set(e164, {
              offerId: e164,
              e164,
              capabilities: { voice: true },
              ...(town ? { locality: town } : {}),
              ...(region ? { region } : {}),
            });
          }
          return [...found.values()];
        },
        { keep },
      );
    },
    async list() {
      const app = await application();
      return (await owned()).map(
        (number): OwnedNumber => ({
          numberId: number,
          e164: number,
          ...(app?.voiceUrl ? { boundTo: app.voiceUrl } : {}),
        }),
      );
    },
    async buy(offer, confirmation) {
      if (!e164.test(offer) || confirmation?.e164 !== offer)
        throw new NumbersError('confirmation', 'Type the exact Bandwidth offer number to confirm.');
      const order = await request(
        'orders',
        'POST',
        `<Order><Name>Cardea</Name><SiteId>${xmlText(subAccountId)}</SiteId><PeerId>${xmlText(locationId)}</PeerId><PartialAllowed>false</PartialAllowed><ExistingTelephoneNumberOrderType><TelephoneNumberList><TelephoneNumber>${offer.slice(2)}</TelephoneNumber></TelephoneNumberList></ExistingTelephoneNumberOrderType></Order>`,
      );
      const id = one(order, 'id') ?? one(order, 'OrderId');
      if (!id || !/^[\w-]{1,64}$/.test(id)) throw failed();
      // An order is taken at once and completed shortly after; give it a few seconds.
      for (let tries = 0; tries < 5; tries++) {
        const status = one(await request(`orders/${id}`), 'OrderStatus');
        if (status === 'COMPLETE') break;
        if (status === 'FAILED' || status === 'PARTIAL')
          throw new NumbersError('unavailable', 'Bandwidth refused the order. Check the account before retrying.');
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (!(await owned()).includes(offer))
        throw new NumbersError(
          'unavailable',
          'Bandwidth took the order but the number is not active yet. Choose it from the owned numbers shortly; do not buy it again.',
        );
      return { numberId: offer, e164: offer };
    },
    async bind(numberId, b) {
      if (!e164.test(numberId) || !(await owned()).includes(numberId))
        throw new NumbersError('not_found', 'Bandwidth has no number with that id in this location.');
      if (!b.voiceUrl.startsWith('https://') || (b.statusUrl && !b.statusUrl.startsWith('https://')))
        throw new NumbersError('invalid', 'Use the public HTTPS address for the Bandwidth number.');
      // One application per location: every number in it rings the same place.
      const fields = `<CallInitiatedCallbackUrl>${xmlText(b.voiceUrl)}</CallInitiatedCallbackUrl><CallInitiatedMethod>POST</CallInitiatedMethod>${
        b.statusUrl ? `<CallStatusCallbackUrl>${xmlText(b.statusUrl)}</CallStatusCallbackUrl>` : ''
      }<CallbackCreds><UserId>${CALLBACK_USER}</UserId><Password>${password}</Password></CallbackCreds>`;
      const app = await application();
      if (!app) {
        const created = await request(
          'applications',
          'POST',
          `<Application><ServiceType>Voice-V2</ServiceType><AppName>Cardea</AppName>${fields}</Application>`,
        );
        const id = one(created, 'ApplicationId');
        if (!id || !/^[\w-]{1,64}$/.test(id)) throw failed();
        await request(
          `${location}/products/origination/settings`,
          'POST',
          `<SipPeerOriginationSettings><VoiceProtocol>HTTP</VoiceProtocol><HttpSettings><HttpVoiceV2AppId>${id}</HttpVoiceV2AppId></HttpSettings></SipPeerOriginationSettings>`,
        );
      } else if (
        app.voiceUrl !== b.voiceUrl ||
        app.user !== CALLBACK_USER ||
        (b.statusUrl !== undefined && app.statusUrl !== b.statusUrl)
      )
        // The password is never read back, so a matching address and user are taken as bound.
        await request(`applications/${app.id}`, 'PATCH', `<Application>${fields}</Application>`);
    },
  };
}
