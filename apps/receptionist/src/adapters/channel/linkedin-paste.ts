// An operator supplies one direct message at a time. The thread survives CLI exits:
// each turn opens the normal memory-backed host with the same salted contact.
import { randomUUID } from 'node:crypto';
import { INBOUND_TEXT_CAP } from '../../channels/text/limits.js';
import { type HeldReplyDraft, runTextChannel } from '../../channels/text/runner.js';
import type { ConversationHost, MessageChannelParts } from '../../contracts/channel.js';
import { deriveContactId } from '../../contracts/contact.js';

export const LINKEDIN = 'channel.linkedin-paste';

export interface Paste {
  profile: string;
  name: string;
  text: string;
}

export function normaliseProfile(input: string): string | undefined {
  const match = /^(?:https?:\/\/)?(?:(?:www|[a-z]{2})\.)?linkedin\.com\/in\/([a-z0-9_-]+)\/?(?:[?#].*)?$/i.exec(
    input.trim(),
  );
  return match?.[1] ? `https://www.linkedin.com/in/${match[1].toLowerCase()}` : undefined;
}

export async function linkedinPaste(host: ConversationHost, salt: string, message: Paste): Promise<HeldReplyDraft> {
  const profile = normaliseProfile(message.profile);
  if (!profile) throw new Error('Expected a LinkedIn profile address.');
  const thread = { id: deriveContactId(salt, 'linkedin', profile) };
  const parts: MessageChannelParts = {
    traits: { kind: 'message', features: ['text', 'threads'] },
    identity: { kind: 'linkedin', assurance: 'claimed', selfPairing: false },
    limits: { maxTextLength: INBOUND_TEXT_CAP },
    async listen(sink) {
      await sink({
        type: 'message',
        thread,
        messageRef: randomUUID(),
        direct: true,
        attachments: 0,
        author: { id: profile, displayName: message.name },
        text: message.text,
      });
    },
    async deliver() {
      throw new Error('Only the operator can send on LinkedIn.');
    },
    async dispose() {},
  };
  let held: HeldReplyDraft | undefined;
  const channel = runTextChannel(parts, {
    salt,
    clock: Date,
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
  if (!held) throw new Error('No LinkedIn reply was drafted.');
  return held;
}
