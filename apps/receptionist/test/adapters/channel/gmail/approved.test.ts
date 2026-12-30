// PANT-4098 (review of PANT-3807): a mail approved in Human Review is sent only when the draft in Gmail is
// still exactly what was approved (text, recipients, subject, no attachment) and nobody wrote in its
// thread since the draft was made. Every refusal is a NotSentError, and nothing is sent.
import { describe, expect, it } from 'vitest';
import { NotSentError } from '../../../../src/contracts/send-approvals.js';
import { incoming } from '../../../support/fake-gmail.js';
import { mailRig } from './rig.js';

const mail = { to: 'quinn@northbridge-partners.example', subject: 'The proposal', text: 'Hello Quinn, a follow-up.' };
const begin = { ...mail, sessionId: 'dsp-1', contactId: 'c-quinn' };

async function composed(onTestFinished: (fn: () => void) => void) {
  const r = await mailRig(
    (fake) => {
      fake.messages = [];
      fake.threads.tnew1 = [];
    },
    {},
    undefined,
    { connected: true, autonomy: () => 'approve_before_send', outbound: async () => true },
  );
  onTestFinished(() => r.close());
  const made = await r.channel.compose(begin);
  const content = await r.channel.heldDraft(made.held);
  return { r, held: made.held, content };
}

describe('PANT-4098 Gmail sends only the approved draft', () => {
  it('reads the draft with its subject, and sends it unchanged', async ({ onTestFinished }) => {
    const { r, held, content } = await composed(onTestFinished);
    expect(content).toMatchObject({ to: [mail.to], subject: mail.subject });
    expect(content.text).toContain('Hello Quinn');
    expect(content.attachments).toBeUndefined();
    await r.channel.sendApproved(held, content);
    expect(r.fake.sent).toHaveLength(1);
  });

  it('refuses when the subject changed after approval', async ({ onTestFinished }) => {
    const { r, held, content } = await composed(onTestFinished);
    r.fake.edited = { subject: 'Something else' };
    await expect(r.channel.sendApproved(held, content)).rejects.toThrow(NotSentError);
    await expect(r.channel.sendApproved(held, content)).rejects.toThrow(/not the text approved/);
    expect(r.fake.sent).toEqual([]);
  });

  it('refuses when a recipient was added after approval', async ({ onTestFinished }) => {
    const { r, held, content } = await composed(onTestFinished);
    r.fake.edited = { to: `${mail.to}, other@example.com` };
    await expect(r.channel.sendApproved(held, content)).rejects.toThrow(NotSentError);
    await expect(r.channel.sendApproved(held, content)).rejects.toThrow(/not the text approved/);
    expect(r.fake.sent).toEqual([]);
  });

  it('reports an attachment, and refuses to send a draft carrying one', async ({ onTestFinished }) => {
    const { r, held, content } = await composed(onTestFinished);
    r.fake.edited = { attachment: 'terms.pdf' };
    expect((await r.channel.heldDraft(held)).attachments).toBe(1);
    await expect(r.channel.sendApproved(held, content)).rejects.toThrow(NotSentError);
    await expect(r.channel.sendApproved(held, content)).rejects.toThrow(/not the text approved/);
    expect(r.fake.sent).toEqual([]);
  });

  it('refuses when someone wrote in the thread after the draft was made', async ({ onTestFinished }) => {
    const { r, held, content } = await composed(onTestFinished);
    r.fake.threads.tnew1 = [{ ...incoming('Actually, not interested.', 'm9'), threadId: 'tnew1' }];
    await expect(r.channel.sendApproved(held, content)).rejects.toThrow(/new message came in the thread/);
    expect(r.fake.sent).toEqual([]);
  });
});
