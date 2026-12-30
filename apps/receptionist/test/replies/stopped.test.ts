// s46-gate (PANT-4339): approving a held reply on a chat channel while our last message has no answer, on every
// surface; and approving with no service running. The channel, the check, the replies and the operations are real.
import { expect, it, onTestFinished } from 'vitest';
import { approvedReply } from '../../src/core/human-review.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { createRepliesService } from '../../src/replies/service.js';
import { getHeldReply, holdReply } from '../../src/replies/store.js';
import { TEXT_CHANNEL_ID, textRig } from '../channels/text/rig.js';

async function rig() {
  const r = await textRig({ answer: () => ({ say: 'We are, from nine.', action: null }) });
  await r.post({ thread: 't1', from: 'U1', text: 'Are you open on Monday?' });
  const contact = await r.store.get<{ id: string }>('select contact_id as id from message_record limit 1');
  const held = await holdReply(r.store, {
    sessionId: 'later',
    channelId: TEXT_CHANNEL_ID,
    threadId: 't1',
    contactId: contact?.id ?? '',
    draftText: 'And on Tuesday too.',
    expireDays: 7,
    now: new Date(r.time.clock.now()),
  });
  if (!held.ok) throw new Error(held.reason);
  const replies = createRepliesService({
    clock: r.time.clock,
    deliver: async (_slug, reply, text) => {
      await r.channel.sendReply?.(approvedReply(reply, text));
    },
  });
  const approve = (via: 'cli' | 'api' | 'mcp', service = replies) =>
    operations.invoke(
      createOperationContext({ home: r.home, via, services: { replies: service } as unknown as OperationServices }),
      'replies.approve',
      { slug: r.slug, id: held.reply.id },
    );
  onTestFinished(() => r.close());
  return { ...r, id: held.reply.id, approve };
}

it.each(['cli', 'api', 'mcp'] as const)(
  'over %s it is refused with the message, its channel and its day',
  async (via) => {
    const r = await rig();
    await expect(r.approve(via)).rejects.toThrow(
      /Not sent: our message ans_\S+ on channel\.text-scripted of \w+ \d+ \w+ has no answer yet\. It stays here until they answer, or until you look at what is out and approve this there/,
    );
    expect(r.texts('t1')).toEqual(['We are, from nine.']);
    expect(await getHeldReply(r.store, r.id)).toMatchObject({
      state: 'held',
      stopReason: expect.stringMatching(/^Not sent: our message/),
    });
  },
);

it('a new message that got its own answer does not free it', async () => {
  const r = await rig();
  r.time.elapse(1_000);
  await r.post({ thread: 't2', from: 'U1', text: 'Thanks!' });
  await expect(r.approve('api')).rejects.toThrow(/has no answer yet/);
});

it('with no service running it says so and sends nothing', async () => {
  const r = await rig();
  const alone = createRepliesService({
    deliver: async () => {
      throw new Error('The receptionist service must be running to send an approved reply.');
    },
    forward: async () => undefined,
  });
  await expect(r.approve('cli', alone)).rejects.toThrow(/service must be running/);
  expect(r.texts('t1')).toEqual(['We are, from nine.']);
  expect((await getHeldReply(r.store, r.id))?.state).toBe('held');
});
