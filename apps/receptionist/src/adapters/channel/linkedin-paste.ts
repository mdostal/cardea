// An operator supplies one direct message at a time. The thread survives CLI exits:
// each turn opens the normal memory-backed host with the same salted contact.
import { randomUUID } from 'node:crypto';
import { INBOUND_TEXT_CAP } from '../../channels/text/limits.js';
import { normaliseProfile } from '../../channels/text/linkedin-profile.js';
import { type HeldReplyDraft, runTextChannel, type TextRecord } from '../../channels/text/runner.js';
import type { ConversationHost, MessageChannelParts } from '../../contracts/channel.js';
import { deriveContactId } from '../../contracts/contact.js';
import { type DirectMessage, party } from './dm-bridge.js';

export { normaliseProfile };

export const LINKEDIN = 'channel.linkedin-paste';

export interface Paste {
  profile: string;
  name: string;
  text: string;
}

export async function draftMessage(
  host: ConversationHost,
  salt: string,
  message: DirectMessage,
  /** A stable reference for the message, so a retried hand-off finds its reply (S13.17); else a new one. */
  messageRef: string = randomUUID(),
  /** Where the message pasted is written down. */
  record?: TextRecord,
): Promise<HeldReplyDraft> {
  const sender = party(message);
  if (!sender) throw new Error('Expected a LinkedIn profile address.');
  const { kind, profile } = sender;
  const thread = { id: deriveContactId(salt, kind, profile) };
  const parts: MessageChannelParts = {
    traits: { kind: 'message', features: ['text', 'threads'] },
    identity: { kind, assurance: 'claimed', selfPairing: false },
    limits: { maxTextLength: INBOUND_TEXT_CAP },
    async listen(sink) {
      await sink({
        type: 'message',
        thread,
        messageRef,
        direct: true,
        attachments: 0,
        author: { id: profile, displayName: message.name },
        text: message.text,
      });
    },
    async deliver() {
      throw new Error('Only the operator can send direct messages.');
    },
    async dispose() {},
  };
  let held: HeldReplyDraft | undefined;
  const channel = runTextChannel(parts, {
    salt,
    clock: Date,
    ...(record === undefined ? {} : { record }),
    audience: () => 'guests',
    repliesHold: () => true,
    async onHoldReply(draft) {
      held = draft;
    },
  });
  const stop = new AbortController();
  const running = channel.run(host, stop.signal);
  try {
    await channel.settled();
  } finally {
    stop.abort();
    await running;
    await channel.dispose();
  }
  if (!held) throw new Error('No direct reply was drafted.');
  return held;
}
