// The scripted text adapter over its in-memory platform, for the message channel conformance suite.
import { scriptedTextChannel } from '../../../src/channels/text/scripted.js';
import type { MessageHarnessFile } from '../message-channel.suite.js';

const THREAD = 'D0HARNESS';

export const harness: MessageHarnessFile = {
  id: 'channel.text-scripted',
  async create() {
    const { parts, platform } = scriptedTextChannel();
    return {
      parts,
      thread: { id: THREAD },
      person: (text, opts = {}) =>
        platform.post({ thread: THREAD, from: 'U0PERSON1', displayName: 'Example Person', text, ...opts }),
      own: async (text) => void (await platform.post({ thread: THREAD, from: 'self', text })),
      automated: async (text) => void (await platform.post({ thread: THREAD, from: 'bot', text })),
      edit: (messageRef, text) => platform.edit(THREAD, messageRef, text),
      delete: (messageRef) => platform.delete(THREAD, messageRef),
      delivered: () => platform.delivered.map((d) => d.text),
      dispose: () => parts.dispose(),
    };
  },
};
