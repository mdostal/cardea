// `contacts_sink.none`: the default sink (D81). It keeps nothing and sends nothing: a proposal, a
// logged conversation and a forget are each answered at once, so the receptionist works the same
// with or without a contact book. What Cardea keeps without a sink is each contact's level and
// reason, the basic lists and handovers, in its own files.
import type { AdapterDescriptor } from '@cardea/conversation';
import { z } from 'zod';
import { CONTACTS_SINK_CAPABILITY, CONTACTS_SINK_NONE_ID, type ContactsSink } from '../../contracts/contacts-sink.js';

/** A sink that holds no record; also what a receptionist with no sink chosen uses. */
export function createNoneSink(): ContactsSink {
  return {
    async propose() {
      return { status: 'not_kept' };
    },
    async log() {
      return { status: 'not_kept' };
    },
    async forget() {
      return { removed: 0, failed: 0 };
    },
  };
}

export const contactsSinkNone: AdapterDescriptor<typeof CONTACTS_SINK_CAPABILITY> = {
  descriptorVersion: 1,
  id: CONTACTS_SINK_NONE_ID,
  capability: CONTACTS_SINK_CAPABILITY,
  title: 'Keep contacts in Cardea only',
  summary:
    'Offers the people a receptionist meets to no contact book. Cardea keeps each contact’s level, the basic lists and handovers, as it does today.',
  firstParty: true,
  settingsVersion: 1,
  settingsSchema: z.strictObject({}),
  secrets: [],
  wizardSteps: [
    {
      id: 'contacts-sink-none',
      title: 'Contacts',
      help: 'Nothing is offered to a contact book. Cardea keeps each contact’s level, the basic lists and handovers on this machine. You can connect a contact book later.',
      fields: [],
    },
  ],
  async doctor() {
    return [{ level: 'ok', message: 'contacts_sink.none: no contact book is connected; nothing leaves Cardea.' }];
  },
  async create() {
    return createNoneSink();
  },
};
