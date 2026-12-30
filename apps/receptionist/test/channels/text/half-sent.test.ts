// s46-gate (PANT-4339): a long answer leaves in parts. When one of them is stopped, the rest is held, and the operator's
// yes sends it after the parts that left: they are the same answer. Any other reply to that message still waits.
import { expect, it, onTestFinished } from 'vitest';
import { StoppedError } from '../../../src/contracts/outgoing.js';
import { approvedReply } from '../../../src/core/human-review.js';
import { createRepliesService } from '../../../src/replies/service.js';
import { dropHeldReply, listHeldReplies } from '../../../src/replies/store.js';
import { TEXT_CHANNEL_ID, textRig } from './rig.js';

const SENTENCES = ['First we look at the plan together.', 'Then we agree on a day.', 'Last comes the visit itself.'];

/** One person asks; the part with this number is stopped, and what is left of the answer is held. */
async function halfSent(stopAt: number) {
  let stopping = true;
  const replies = createRepliesService({
    clock: { now: () => r.time.clock.now() },
    deliver: async (_slug, reply, text, how) => {
      await r.channel.sendReply?.(approvedReply(reply, text, how));
    },
  });
  const r = await textRig({
    ownSalt: true,
    adapter: { maxTextLength: 40 },
    answer: () => ({ say: SENTENCES.join(' '), action: null }),
    async beforeGate(message) {
      if (stopping && message.purpose === 'answer' && message.answers.part === `reply:${stopAt}`)
        throw new StoppedError('Not sent: another message to this person is being sent at this moment.');
    },
    async onHoldReply(draft) {
      const held = await replies.hold(r.home, r.slug, {
        sessionId: draft.sessionId,
        channelId: TEXT_CHANNEL_ID,
        thread: draft.thread,
        inReplyTo: draft.inReplyTo,
        contactId: draft.contactId,
        draftText: draft.text,
        expireDays: 7,
        stopReason: draft.stopped,
        partsLeft: draft.partsLeft,
      });
      if (!held.ok) throw new Error(held.reason);
    },
  });
  onTestFinished(() => r.close());
  await r.post({ thread: 't1', from: 'U1', text: 'How does it go?' });
  stopping = false;
  const [rest] = await listHeldReplies(r.store, { state: 'held' });
  if (rest === undefined) throw new Error('nothing was held');
  return { r, replies, rest };
}

it.each([1, 2])('the rest of an answer goes after its first %i part(s)', async (stopAt) => {
  const { r, replies, rest } = await halfSent(stopAt);
  expect(r.texts('t1')).toEqual(SENTENCES.slice(0, stopAt));
  expect(await replies.approve(r.home, r.slug, rest.id)).toMatchObject({ ok: true });
  expect(r.texts('t1').join(' ').replaceAll('\n', ' ')).toBe(SENTENCES.join(' '));
});

it('another reply to the same message does not, and neither does the rest once something else was said', async () => {
  const { r, replies, rest } = await halfSent(1);
  await dropHeldReply(r.store, rest.id);
  const hold = async (partsLeft?: number) => {
    const held = await replies.hold(r.home, r.slug, {
      sessionId: rest.sessionId,
      channelId: TEXT_CHANNEL_ID,
      thread: { id: rest.threadId },
      inReplyTo: rest.inReplyTo,
      contactId: rest.contactId,
      draftText: 'By the way, we have an offer.',
      expireDays: 7,
      partsLeft,
    });
    if (!held.ok) throw new Error(held.reason);
    return held.reply.id;
  };
  const other = await hold();
  const refused = { ok: false, reason: expect.stringContaining('has no answer yet') };
  expect(await replies.approve(r.home, r.slug, other)).toMatchObject(refused);
  await dropHeldReply(r.store, other);
  // The rest itself goes once; what follows it is on top of it.
  expect(await replies.approve(r.home, r.slug, await hold(1))).toMatchObject({ ok: true });
  expect(await replies.approve(r.home, r.slug, await hold(1))).toMatchObject(refused);
  expect(r.texts('t1')).toHaveLength(2);
});
