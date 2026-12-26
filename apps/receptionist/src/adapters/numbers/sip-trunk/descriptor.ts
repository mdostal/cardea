// The numbers of a SIP trunk (PANT-3025). The number lives with the SIP trunk company: the operator buys it
// in the company's portal and types it into the SIP trunk channel's setup, which is where the calls to it are
// taken. Buying one from setup is per company and planned; until then this adapter has nothing to search,
// buy or bind, and its one wizard step only says where the number comes from.
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { type NumbersAdapter, NumbersError } from '../../../contracts/numbers.js';
import { PHONE_SIP_ID } from '../../channel/phone-sip/descriptor.js';

export const NUMBERS_SIP_TRUNK_ID = 'numbers.sip-trunk';

const SipTrunkNumbersSettingsSchema = z.strictObject({});

const planned = (): never => {
  throw new NumbersError(
    'unavailable',
    'Buying a number for a SIP trunk from setup is planned: buy it in your SIP trunk company’s portal and add it to the SIP trunk channel.',
  );
};

export function sipTrunkNumbers(): NumbersAdapter {
  return {
    channelId: PHONE_SIP_ID,
    async connect() {
      return { accountLabel: 'SIP trunk', trial: false };
    },
    filters: () => ({
      areaCode: false,
      town: false,
      region: false,
      townNeedsRegion: false,
      digits: false,
      tollFree: false,
    }),
    search: async () => planned(),
    buy: async () => planned(),
    async list() {
      return [];
    },
    // The company routes the number to the trunk; there is no webhook to point.
    bind: async () => planned(),
  };
}

export const numbersSipTrunk: AdapterDescriptor<'numbers'> = {
  descriptorVersion: 1,
  id: NUMBERS_SIP_TRUNK_ID,
  capability: 'numbers',
  title: 'SIP trunk numbers',
  summary: 'The numbers on your SIP trunk, bought in the company’s portal; buying from setup is planned.',
  firstParty: false,
  settingsVersion: 1,
  settingsSchema: SipTrunkNumbersSettingsSchema,
  secrets: [],
  wizardSteps: [
    {
      id: 'numbers',
      title: 'SIP trunk numbers',
      help: 'Buy the number in your SIP trunk company’s portal and point it at your trunk; you type it into the SIP trunk channel’s setup.',
      fields: [],
    },
  ],
  async doctor() {
    return [{ level: 'ok', message: 'The SIP trunk numbers are set in the SIP trunk channel.' }];
  },
  async create(_scope, settings) {
    SipTrunkNumbersSettingsSchema.parse(settings ?? {});
    return sipTrunkNumbers();
  },
};
