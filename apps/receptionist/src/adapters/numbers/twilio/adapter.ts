// The Twilio `NumbersAdapter` (s1-numbers-twilio, D16, D24): connect the account, search local numbers
// with voice, buy one only against the typed number, list the account's numbers and bind a number's voice
// webhook, and place the forwarding test call of s11-one-phone. It talks to Twilio only through `TwilioNumbersClient` (client.ts), so it never sees the SDK or
// a credential.

import {
  NUMBERS_SEARCH_CAP,
  type NumberOffer,
  type NumbersAdapter,
  NumbersError,
  type OwnedNumber,
  type PurchaseConfirmation,
} from '../../../contracts/numbers.js';
import type { TwilioIncomingRecord, TwilioNumbersClient, TwilioPricingRecord } from './client.js';

const E164 = /^\+[1-9]\d{1,14}$/;
const COUNTRY = /^[A-Z]{2}$/;
const AREA_CODE = /^\d{2,5}$/;
const CONTAINS = /^[0-9A-Za-z*+]{1,16}$/;

/** What `connect` tells the wizard about a trial account before it offers to buy. */
export const TRIAL_NOTICE =
  'This Twilio account is on trial: it calls only verified numbers, callers first hear a trial notice, and it may own one number. Upgrade it in the Twilio console to remove these limits.';

function owned(record: TwilioIncomingRecord): OwnedNumber {
  const out: OwnedNumber = { numberId: record.sid, e164: record.phoneNumber };
  if (record.voiceUrl) out.boundTo = record.voiceUrl;
  return out;
}

/** The local-number monthly price, when the pricing resource gave one. */
function localPrice(pricing: TwilioPricingRecord | undefined): NumberOffer['monthlyPrice'] {
  const row = pricing?.prices.find((p) => p.numberType.toLowerCase() === 'local');
  const amount = row?.currentPrice ?? row?.basePrice;
  if (pricing === undefined || amount === undefined) return undefined;
  return { amount, currency: pricing.priceUnit.toUpperCase() };
}

export function createTwilioNumbers(client: TwilioNumbersClient): NumbersAdapter {
  return {
    async connect() {
      const account = await client.fetchAccount();
      const trial = account.type !== 'Full';
      const name = account.friendlyName.trim() || 'Twilio account';
      return { accountLabel: `${name} (${trial ? 'trial' : 'full'})`, trial };
    },

    async search(q) {
      const country = q.country.toUpperCase();
      if (!COUNTRY.test(country))
        throw new NumbersError('invalid', 'The country must be a two-letter ISO code, like US.');
      if (q.areaCode !== undefined && !AREA_CODE.test(q.areaCode)) {
        throw new NumbersError('invalid', 'The area code must be 2 to 5 digits.');
      }
      if (q.contains !== undefined && !CONTAINS.test(q.contains)) {
        throw new NumbersError('invalid', 'The pattern may hold only digits, letters and *.');
      }
      const limit = Math.max(1, Math.min(Math.floor(q.limit) || 1, NUMBERS_SEARCH_CAP));
      const rows = await client.searchLocal(country, {
        voiceEnabled: true,
        limit,
        ...(q.areaCode === undefined ? {} : { areaCode: Number(q.areaCode) }),
        ...(q.contains === undefined ? {} : { contains: q.contains }),
      });
      const offers = rows.filter((row) => row.voice && E164.test(row.phoneNumber)).slice(0, limit);
      if (offers.length === 0) return [];
      // Pricing is optional: some accounts and countries give none, and the wizard then says the price
      // is shown by the carrier at purchase.
      let pricing: TwilioPricingRecord | undefined;
      try {
        pricing = await client.fetchPricing(country);
      } catch (error) {
        if (error instanceof NumbersError && error.kind === 'auth') throw error;
        pricing = undefined;
      }
      const monthlyPrice = localPrice(pricing);
      return offers.map((row) => {
        const offer: NumberOffer = { offerId: row.phoneNumber, e164: row.phoneNumber, capabilities: { voice: true } };
        if (row.locality) offer.locality = row.locality;
        if (monthlyPrice) offer.monthlyPrice = { ...monthlyPrice };
        return offer;
      });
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

    // The answered leg's TwiML is inline (client.ts), so `answerUrl` is not used on Twilio.
    async placeTestCall(from, to) {
      if (!E164.test(from) || !E164.test(to)) throw new NumbersError('invalid', 'Check both numbers.');
      await client.createTestCall(from, to);
    },
  };
}
