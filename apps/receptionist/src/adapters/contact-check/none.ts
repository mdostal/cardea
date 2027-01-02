// `contact_check.none`: the default (PANT-4920). No shared contact check is asked; every person is free and a
// wait or a no is kept only in Cardea's own records.
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { CONTACT_CHECK_CAPABILITY, CONTACT_CHECK_NONE_ID, type ContactCheck } from '../../contracts/contact-check.js';

/** A contact check that asks nobody; also what a receptionist with none chosen uses. */
export function createNoneContactCheck(): ContactCheck {
  return {
    async check() {
      return { state: 'free', until: null };
    },
    async hold() {
      return 'recorded';
    },
  };
}

export const contactCheckNone: AdapterDescriptor<typeof CONTACT_CHECK_CAPABILITY> = {
  descriptorVersion: 1,
  id: CONTACT_CHECK_NONE_ID,
  capability: CONTACT_CHECK_CAPABILITY,
  title: 'No shared contact check',
  summary: 'Writes first messages without asking anybody else. A wait or a no stays in Cardea’s own records.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.strictObject({}),
  secrets: [],
  wizardSteps: [
    {
      id: 'contact-check-none',
      title: 'Contact check',
      help: 'No other sender is asked before a first message. You can connect one later.',
      fields: [],
    },
  ],
  async doctor() {
    return [
      { level: 'ok', message: 'contact_check.none: no shared contact check is connected; nothing is asked or sent.' },
    ];
  },
  async create() {
    return createNoneContactCheck();
  },
};
