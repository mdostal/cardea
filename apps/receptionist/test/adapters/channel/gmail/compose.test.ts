// PANT-2939 (S13.10, D88): a mail Cardea starts. `compose` prepares a draft in the mailbox and holds it;
// it never sends. Approving the held reply sends it in approve-before-send only, past the leak guard;
// draft-only never sends; a reply in the thread is told to the dispatch.
import { describe, expect, it } from 'vitest';
import type { OutboundDraft } from '../../../../src/channels/kind.js';
import { mailRig } from './rig.js';

const mail = { to: 'quinn@northbridge-partners.example', subject: 'The proposal', text: 'Hello Quinn, a follow-up.' };
const begin = { ...mail, sessionId: 'dsp-1', contactId: 'c-quinn' };

/** A mailbox with nothing waiting in it, so the only draft is the one composed. */
const quiet = (fake: { messages: unknown[] }) => {
  fake.messages = [];
};

function guard() {
  const asked: OutboundDraft[] = [];
  return {
    asked,
    async outbound(draft: OutboundDraft) {
      asked.push(draft);
      return true;
    },
  };
}

describe('PANT-2939 Gmail compose', () => {
  it('makes a new draft with no In-Reply-To, holds it, and sends nothing', async ({ onTestFinished }) => {
    const r = await mailRig(quiet, {}, undefined, { autonomy: () => 'draft_only' });
    onTestFinished(() => r.close());
    const made = await r.channel.compose(begin);
    expect(made.thread).toBe('tnew1');
    expect(r.fake.sent).toEqual([]);
    const draft = r.fake.drafts.at(-1)?.raw ?? '';
    expect(draft).toContain(`To: ${mail.to}`);
    expect(draft).toContain('Subject: The proposal');
    expect(draft.toLowerCase()).not.toContain('in-reply-to');
    const held = (await r.replies()).find((x) => x.id === made.held);
    expect(held).toMatchObject({ state: 'held', threadId: 'tnew1', contactId: 'c-quinn' });
    expect(held?.draftText).toContain('Hello Quinn, a follow-up.');
    // Draft-only never sends, even asked to.
    await expect(r.channel.sendHeld(made.held)).rejects.toThrow(/only drafts/);
    expect(r.fake.sent).toEqual([]);
  });

  it('a date in the subject that does not fit keeps the mail out of the mailbox (PANT-4343)', async ({
    onTestFinished,
  }) => {
    const r = await mailRig(quiet, {}, undefined, {
      connected: true,
      autonomy: () => 'approve_before_send',
      outbound: guard().outbound,
    });
    onTestFinished(() => r.close());
    const before = r.fake.drafts.length;
    // 10 March 2037 is a Tuesday.
    const made = await r.channel.compose({ ...begin, subject: 'Our meeting on Monday 10 March 2037' });
    expect(r.fake.drafts).toHaveLength(before);
    await expect(r.channel.sendHeld(made.held)).rejects.toThrow(/10 March 2037/);
    expect(r.fake.sent).toEqual([]);
  });

  it('refuses to make a draft in observe-only', async ({ onTestFinished }) => {
    const r = await mailRig(quiet, {}, undefined, { autonomy: () => 'observe_only' });
    onTestFinished(() => r.close());
    const before = r.fake.drafts.length;
    await expect(r.channel.compose(begin)).rejects.toThrow(/does not draft/);
    expect(r.fake.drafts).toHaveLength(before);
  });

  it('sends on approval in approve-before-send, only past the leak guard, as the mail of a thread of its own', async ({
    onTestFinished,
  }) => {
    const g = guard();
    const r = await mailRig(quiet, {}, undefined, {
      connected: true,
      autonomy: () => 'approve_before_send',
      outbound: g.outbound,
    });
    onTestFinished(() => r.close());
    const made = await r.channel.compose(begin);
    await r.channel.sendHeld(made.held);
    expect(r.fake.sent).toHaveLength(1);
    expect(g.asked).toHaveLength(1);
    expect(g.asked[0]?.recipients).toEqual([{ kind: 'mail', address: mail.to }]);
  });

  it('a leak guard that refuses stops the send', async ({ onTestFinished }) => {
    const r = await mailRig(quiet, {}, undefined, {
      autonomy: () => 'approve_before_send',
      outbound: async () => false,
    });
    onTestFinished(() => r.close());
    const made = await r.channel.compose(begin);
    await expect(r.channel.sendHeld(made.held)).rejects.toThrow(/leak guard/);
    expect(r.fake.sent).toEqual([]);
  });

  it('tells the dispatch of each message that arrives, with its thread', async ({ onTestFinished }) => {
    const seen: { thread: string; ref: string; scam: boolean }[] = [];
    const r = await mailRig(undefined, {}, undefined, {
      autonomy: () => 'draft_only',
      dispatch: {
        async inbound(event) {
          seen.push(event);
        },
      },
    });
    onTestFinished(() => r.close());
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ thread: 'thread1', scam: false });
  });

  it('hands the sender and text of each message to the one-pager filing (PANT-3540)', async ({ onTestFinished }) => {
    const seen: { sender: string; text: string }[] = [];
    const r = await mailRig(undefined, {}, undefined, {
      autonomy: () => 'draft_only',
      onePager: {
        async inbound(mail) {
          seen.push(mail);
        },
      },
    });
    onTestFinished(() => r.close());
    expect(seen).toHaveLength(1);
    expect(seen[0]?.sender).toBe('guest@example.com');
    expect(seen[0]?.text).toContain('Hello');
  });
});
