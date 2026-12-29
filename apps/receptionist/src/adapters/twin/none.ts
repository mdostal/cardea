// `twin.none`: the default (so-21, PANT-3845). No twin is asked; the receptionist answers as it always has.
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { TWIN_CAPABILITY, TWIN_NONE_ID } from '../../contracts/twin.js';

export const twinNone: AdapterDescriptor<typeof TWIN_CAPABILITY> = {
  descriptorVersion: 1,
  id: TWIN_NONE_ID,
  capability: TWIN_CAPABILITY,
  title: 'No twin',
  summary: 'Answers for the owner from the receptionist’s own knowledge only. No twin is asked.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.strictObject({}),
  secrets: [],
  wizardSteps: [
    {
      id: 'twin-none',
      title: 'Twin',
      help: 'No twin is asked. You can connect one later.',
      fields: [],
    },
  ],
  async doctor() {
    return [{ level: 'ok', message: 'twin.none: no twin is connected; nothing is asked or sent.' }];
  },
  // Undefined: a call with no twin asks nothing and starts nothing.
  async create() {
    return undefined;
  },
};
