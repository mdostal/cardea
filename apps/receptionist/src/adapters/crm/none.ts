// `crm.none`: the default (s21-crm-gigradar, PANT-3406). No CRM is asked; a rating uses Cardea's own signals.
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { CRM_CAPABILITY, CRM_NONE_ID, type Crm } from '../../contracts/crm.js';

/** A CRM that is never asked; also what a receptionist with no CRM chosen uses. */
export function createNoneCrm(): Crm {
  return {
    async suggest() {
      return { status: 'none' };
    },
  };
}

export const crmNone: AdapterDescriptor<typeof CRM_CAPABILITY> = {
  descriptorVersion: 1,
  id: CRM_NONE_ID,
  capability: CRM_CAPABILITY,
  title: 'No CRM',
  summary: 'Rates bookings and mail threads from Cardea’s own signals only. Nothing is asked of a CRM.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.strictObject({}),
  secrets: [],
  wizardSteps: [
    {
      id: 'crm-none',
      title: 'CRM',
      help: 'No CRM is asked. Ratings use the brief, the request and the contact’s history. You can connect one later.',
      fields: [],
    },
  ],
  async doctor() {
    return [{ level: 'ok', message: 'crm.none: no CRM is connected; nothing is asked or sent.' }];
  },
  async create() {
    return createNoneCrm();
  },
};
