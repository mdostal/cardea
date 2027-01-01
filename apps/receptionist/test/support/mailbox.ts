// A mailbox side of the held replies for a rig that has no receptionist file and tests something else.
import type { MailboxContext } from '../../src/adapters/channel/gmail/channel.js';

export const mailboxStub = (over: Partial<MailboxContext['mailbox']> = {}): MailboxContext['mailbox'] => ({
  hold: async () => 'held',
  finish: async () => {},
  waits: async () => true,
  kept: async () => undefined,
  keep: async () => true,
  placed: async () => {},
  started: async () => {},
  contact: async () => 'ct_1',
  yes: async () => undefined,
  remark: async () => {},
  ...over,
});
