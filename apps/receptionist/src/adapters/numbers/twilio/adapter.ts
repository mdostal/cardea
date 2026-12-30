// The Twilio `NumbersAdapter` (s1-numbers-twilio, D16, D24): connect the account, search local numbers
// with voice, buy one only against the typed number, list the account's numbers and bind a number's voice
// webhook. It talks to Twilio only through `TwilioNumbersClient` (client.ts), so it never sees the SDK or
// a credential.

import {
  type NumberFilters,
  type NumberNeed,
  type NumberOffer,
  type NumbersAdapter,
  NumbersError,
  type OwnedNumber,
  type PurchaseConfirmation,
} from '../../../contracts/numbers.js';
import { hasAreaCodes, regionOfNumber } from '../../../phone/area-codes.js';
import { checkedQuery, pageBySize } from '../search.js';
import type { TwilioIncomingRecord, TwilioNumbersClient, TwilioPricingRecord } from './client.js';

const E164 = /^\+[1-9]\d{1,14}$/;
const NEEDS: Readonly<Record<string, NumberNeed>> = {
  any: 'address',
  local: 'address_in_country',
  foreign: 'address_abroad',
};

// GET .../AvailablePhoneNumbers/{cc}/Local and /TollFree, read on 25 December 2026 at
// https://www.twilio.com/docs/phone-numbers/api/availablephonenumberlocal-resource and
// https://www.twilio.com/docs/phone-numbers/api/availablephonenumber-tollfree-resource:
// Contains (2 to 16 characters) and InLocality in any country; AreaCode and InRegion "only phone numbers in the US
// and Canada"; PageSize at most 1000. The answer names the address a number requires (addressRequirements).
export const twilioFilters = (country: string): NumberFilters => ({
  areaCode: hasAreaCodes(country),
  town: true,
  region: hasAreaCodes(country),
  townNeedsRegion: false,
  digits: true,
  tollFree: true,
});

/** What `connect` tells the wizard about a trial account before it offers to buy. */
export const TRIAL_NOTICE =
  'This Twilio account is on trial: it calls only verified numbers, callers first hear a trial notice, and it may own one number. Upgrade it in the Twilio console to remove these limits.';

function owned(record: TwilioIncomingRecord): OwnedNumber {
  const out: OwnedNumber = { numberId: record.sid, e164: record.phoneNumber };
  if (record.voiceUrl) out.boundTo = record.voiceUrl;
  return out;
}

/** The monthly price of a local or toll free number, when the pricing resource gave one. */
function priceFor(pricing: TwilioPricingRecord | undefined, type: 'local' | 'toll free'): NumberOffer['monthlyPrice'] {
  const row = pricing?.prices.find((p) => p.numberType.toLowerCase() === type);
  const amount = row?.currentPrice ?? row?.basePrice;
  if (pricing === undefined || amount === undefined) return undefined;
  return { amount, currency: pricing.priceUnit.toUpperCase() };
}

/** `company` is another carrier that speaks Twilio's API, with its own filters and its own limit on one search. */
export function createTwilioNumbers(
  client: TwilioNumbersClient,
  company: { name: string; filters(country: string): NumberFilters; most?: number } = {
    name: 'Twilio',
    filters: twilioFilters,
  },
): NumbersAdapter {
  return {
    async connect() {
      const account = await client.fetchAccount();
      const trial = account.type !== 'Full';
      const name = account.friendlyName.trim() || 'Twilio account';
      return { accountLabel: `${name} (${trial ? 'trial' : 'full'})`, trial };
    },

    filters: company.filters,

    async search(query) {
      const q = checkedQuery(company.name, company.filters, query);
      const { country, tollFree } = q;
      const contains = q.exact ?? q.digits;
      // One digit is too short for the company's own pattern, so it is looked for in the answer.
      const own = contains === undefined || contains.length >= 2;
      const page = await pageBySize(
        q,
        async (limit) => {
          const rows = await client
            .searchNumbers(country, {
              limit,
              ...(tollFree ? { tollFree } : {}),
              ...(q.areaCode === undefined ? {} : { areaCode: Number(q.areaCode) }),
              ...(q.town === undefined ? {} : { inLocality: q.town }),
              ...(q.region === undefined ? {} : { inRegion: q.region }),
              ...(contains === undefined || !own ? {} : { contains }),
            })
            .catch((error: unknown) => {
              // A country without toll free numbers has no such list at all.
              if (tollFree && error instanceof NumbersError && error.kind === 'not_found') return [];
              throw error;
            });
          return rows
            .filter((row) => row.voice && E164.test(row.phoneNumber))
            .map((row): NumberOffer => {
              const region = tollFree
                ? undefined
                : row.region && /^[A-Z]{2}$/.test(row.region)
                  ? row.region
                  : regionOfNumber(row.phoneNumber);
              const needs = row.addressRequirements && NEEDS[row.addressRequirements];
              return {
                offerId: row.phoneNumber,
                e164: row.phoneNumber,
                capabilities: { voice: true, ...(row.sms === undefined ? {} : { sms: row.sms }) },
                ...(row.locality ? { locality: row.locality } : {}),
                ...(region ? { region } : {}),
                ...(needs ? { needs } : {}),
              };
            });
        },
        {
          ...(company.most === undefined ? {} : { most: company.most }),
          keep: own ? undefined : (offer) => offer.e164.slice(1).includes(contains),
        },
      );
      if (page.offers.length === 0) return page;
      // Pricing is optional: some accounts and countries give none, and the wizard then says the price
      // is shown by the carrier at purchase.
      let pricing: TwilioPricingRecord | undefined;
      try {
        pricing = await client.fetchPricing(country);
      } catch (error) {
        if (error instanceof NumbersError && error.kind === 'auth') throw error;
        pricing = undefined;
      }
      const monthlyPrice = priceFor(pricing, tollFree ? 'toll free' : 'local');
      if (monthlyPrice) for (const offer of page.offers) offer.monthlyPrice = { ...monthlyPrice };
      return page;
    },

    async buy(offerId: string, confirm: PurchaseConfirmation) {
      // The offer id is the offer's number in E.164; the purchase needs it typed back exactly.
      if (typeof offerId !== 'string' || !E164.test(offerId)) {
        throw new NumbersError('invalid', 'That is not a Twilio offer id; search for numbers first.');
      }
      const typed = (confirm as PurchaseConfirmation | undefined)?.e164;
      if (typeof typed !== 'string' || typed !== offerId) {
        throw new NumbersError(
          'confirmation',
          'Nothing was bought: type the offer number exactly, in E.164 form, to confirm the purchase.',
        );
      }
      return owned(await client.createIncoming(offerId));
    },

    async list() {
      return (await client.listIncoming()).map(owned);
    },

    async bind(numberId, b) {
      const current = await client.fetchIncoming(numberId);
      const sameVoice = current.voiceUrl === b.voiceUrl && current.voiceMethod?.toUpperCase() === 'POST';
      const sameStatus = b.statusUrl === undefined || current.statusCallback === b.statusUrl;
      if (sameVoice && sameStatus) return;
      await client.updateIncoming(numberId, {
        voiceUrl: b.voiceUrl,
        voiceMethod: 'POST',
        ...(b.statusUrl === undefined ? {} : { statusCallback: b.statusUrl, statusCallbackMethod: 'POST' as const }),
      });
    },

    // `VoiceCallerIdLookup` makes the voice webhook carry `CallerName` (PANT-3641); only Twilio's own client has it.
    ...(client.setCallerIdLookup === undefined
      ? {}
      : {
          nameLookup: (numberId: string, on: boolean) => client.setCallerIdLookup?.(numberId, on) ?? Promise.resolve(),
          nameLookupNow: (numberId: string) => client.callerIdLookup?.(numberId) ?? Promise.resolve(undefined),
        }),
  };
}
