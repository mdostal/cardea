// `lookup.none` (s24-research): no lookups. The call screen still lists the names and sites heard, and a press on
// Look up says lookups are off; nothing leaves the install.
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { LOOKUP_CAPABILITY, LOOKUP_NONE_ID, type Lookup } from '../../contracts/lookup.js';

/** A lookup that never looks anything up. */
export function createNoneLookup(): Lookup {
  return {
    async homepage() {
      return { kind: 'off' };
    },
  };
}

export const lookupNone: AdapterDescriptor<typeof LOOKUP_CAPABILITY> = {
  descriptorVersion: 1,
  id: LOOKUP_NONE_ID,
  capability: LOOKUP_CAPABILITY,
  title: 'No look-ups',
  summary: 'The call screen looks nothing up. Nothing about a meeting leaves Cardea.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.strictObject({}),
  secrets: [],
  wizardSteps: [
    {
      id: 'lookup-none',
      title: 'Look-ups',
      help: 'The call screen lists the names and sites it hears, and looks none of them up. You can turn look-ups on later.',
      fields: [],
    },
  ],
  async doctor() {
    return [{ level: 'ok', message: 'lookup.none: nothing is looked up or sent.' }];
  },
  async create() {
    return createNoneLookup();
  },
};
