// PANT-4098 (review of PANT-3807): with `human_review.reply` on, every channel Cardea sends itself holds
// its replies so none goes out live, whatever `replies.hold` says; and the Human Review sender reads and
// sends only through a running channel, never from stored text while the channel is stopped.

import { describe, expect, it } from 'vitest';
import type { ApprovedReply } from '../../src/channels/text/runner.js';
import { NotSentError } from '../../src/contracts/send-approvals.js';
import type { ChannelInstance } from '../../src/core/connected-channels.js';
import { holdsReplies } from '../../src/core/connected-channels.js';
import { channelReviewSender } from '../../src/core/human-review.js';
import type { StoredHeldReply } from '../../src/replies/store.js';
import type { ChannelEntry } from '../../src/settings/schema.js';

const entry = (id: string, replies_hold?: boolean) =>
  ({ id, ...(replies_hold === undefined ? {} : { replies_hold }) }) as ChannelEntry;

describe('PANT-4098 human_review.reply holds replies', () => {
  it('holds a chat channel with replies.hold off once human_review.reply is on', () => {
    expect(holdsReplies({ repliesHoldDefault: false }, entry('channel.slack', false))).toBe(false);
    expect(holdsReplies({ humanReviewReply: true, repliesHoldDefault: false }, entry('channel.slack', false))).toBe(
      true,
    );
    expect(holdsReplies({ humanReviewReply: true }, entry('channel.gmail', false))).toBe(true);
  });

  it('leaves channels where the owner sends by hand as replies.hold says', () => {
    expect(holdsReplies({ humanReviewReply: true }, entry('channel.dm-bridge', false))).toBe(false);
    expect(holdsReplies({ humanReviewReply: true }, entry('channel.imap', false))).toBe(false);
  });
});

const reply = {
  id: 'held-1',
  channelId: 'channel.slack',
  threadId: 'thread-1',
  contactId: 'contact-0001',
  draftText: 'Stored text',
  editedText: null,
  inReplyTo: 'm1',
} as unknown as StoredHeldReply;

describe('PANT-4098 Human Review sender', () => {
  it('refuses to read or send while the channel is not running, and never falls back to stored text', async () => {
    const sender = channelReviewSender(() => undefined);
    await expect(sender.content(reply)).rejects.toThrow(NotSentError);
    await expect(sender.send(reply, { text: 'Stored text', to: ['contact-0001'] })).rejects.toThrow(/not running/);
  });

  it('reads and sends a Gmail-like channel through its draft, exactly as approved', async () => {
    const calls: string[] = [];
    const instance = {
      async heldDraft(id: string) {
        calls.push(`read ${id}`);
        return { text: 'As in Gmail', to: ['quinn@example.com'], subject: 'Re: hi' };
      },
      async sendApproved(id: string, exact: { text: string }) {
        calls.push(`send ${id} ${exact.text}`);
        return { text: exact.text };
      },
    } as unknown as ChannelInstance;
    const sender = channelReviewSender(() => instance);
    const content = await sender.content(reply);
    expect(content.subject).toBe('Re: hi');
    await sender.send(reply, content);
    expect(calls).toEqual(['read held-1', 'send held-1 As in Gmail']);
  });

  it('delivers the approved text on a chat channel, and refuses one that can only send its own draft', async () => {
    const delivered: string[] = [];
    const chat = {
      async sendReply({ id, thread, text, inReplyTo }: ApprovedReply) {
        delivered.push(`${id}|${thread.id}|${text}|${inReplyTo}`);
      },
    } as unknown as ChannelInstance;
    const sender = channelReviewSender(() => chat);
    expect(await sender.content(reply)).toEqual({ text: 'Stored text', to: ['contact-0001'] });
    await sender.send(reply, { text: 'Approved', to: ['contact-0001'] });
    expect(delivered).toEqual(['held-1|thread-1|Approved|m1']);

    const draftsOnly = {
      async sendHeld() {
        return { text: 'x' };
      },
    } as unknown as ChannelInstance;
    await expect(channelReviewSender(() => draftsOnly).send(reply, { text: 'x', to: [] })).rejects.toThrow(
      NotSentError,
    );
  });
});
