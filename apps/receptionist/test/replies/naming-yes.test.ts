// s46-approve (PANT-4340, D180): a reply stopped on top of an unanswered message of ours is shown with that message, its
// channel and its day, and what could not be read; a yes that hands the mark back lets it go, for exactly what was shown.
import { writeFileSync } from 'node:fs';
import { expect, it, onTestFinished } from 'vitest';
import { approvedReply } from '../../src/core/human-review.js';
import { createOperationContext } from '../../src/operations/context.js';
import { operations } from '../../src/operations/index.js';
import type { OperationServices } from '../../src/operations/types.js';
import { recordHeard, recordLeft } from '../../src/outgoing/record.js';
import { createRepliesService } from '../../src/replies/service.js';
import { getHeldReply, holdReply, type SendHow } from '../../src/replies/store.js';
import type { ReceptionistStore } from '../../src/store/receptionist-store.js';
import { TEXT_CHANNEL_ID, textRig } from '../channels/text/rig.js';
import { receptionistDbPath } from '../store/fixtures.js';

async function rig(opts: Parameters<typeof textRig>[0] = {}) {
  const r = await textRig({ ownSalt: true, ...opts });
  onTestFinished(() => r.close());
  const extra: SendHow = {};
  const replies = createRepliesService({
    clock: r.time.clock,
    deliver: async (_slug, reply, text, how) => {
      await r.channel.sendReply?.(approvedReply(reply, text, { ...how, ...extra }));
    },
  });
  const line = (ref: string, more: object) => {
    r.time.elapse(1_000);
    const at = new Date(r.time.clock.now()).toISOString();
    return { contactId: 'ct_1', channelId: TEXT_CHANNEL_ID, threadId: 't1', ref, at, ...more };
  };
  const salt = r.store.contactSalt ?? '';
  const heard = (ref: string, more: object = {}) => recordHeard(r.store, salt, line(ref, more));
  const left = (ref: string, more: object = {}, on: ReceptionistStore = r.store) =>
    recordLeft(on, salt, { purpose: 'reply', ...line(ref, more) });
  const hold = async (sessionId = 's1') => {
    const made = await holdReply(r.store, {
      sessionId,
      channelId: TEXT_CHANNEL_ID,
      threadId: 't1',
      inReplyTo: 'm1',
      contactId: 'ct_1',
      draftText: 'Tuesday works.',
      expireDays: 7,
      now: new Date(r.time.clock.now()),
    });
    if (!made.ok) throw new Error(made.reason);
    return made.reply.id;
  };
  const invoke = async (via: 'cli' | 'api' | 'mcp', name: string, input: object) =>
    (await operations.invoke(
      createOperationContext({ home: r.home, via, services: { replies } as unknown as OperationServices }),
      name,
      { slug: r.slug, ...input },
      // biome-ignore lint/suspicious/noExplicitAny: read as the surface gives it.
    )) as any;
  return {
    ...r,
    replies,
    extra,
    heard,
    left,
    hold,
    invoke,
    show: (id: string) => replies.show(r.home, r.slug, id),
    approve: (id: string, seen?: string) =>
      replies.approve(r.home, r.slug, id, undefined, seen === undefined ? {} : { seen }),
  };
}

const onTop = expect.stringMatching(
  /^Not sent: our message out-1 on channel\.slack of \w+ \d+ \w+ has no answer yet\./,
);

it.each(['cli', 'api', 'mcp'] as const)(
  'over %s it shows the reason, our message and its day, and a yes that names it sends',
  async (via) => {
    const r = await rig();
    await r.heard('m1');
    const id = await r.hold();
    await r.left('out-1', { channelId: 'channel.slack', threadId: 'D1', words: 'Did you get my mail?' });
    await expect(r.invoke(via, 'replies.approve', { id })).rejects.toThrow(/our message out-1 on channel\.slack/);
    const shown = await r.invoke(via, 'replies.show', { id });
    const data = shown.data ?? shown;
    expect(data).toMatchObject({
      reply: { state: 'held', stop_reason: onTop },
      out: [{ channel: 'channel.slack', at: expect.any(String), other_receptionist: false }],
      unread: [],
      yes: 'sends',
    });
    expect(JSON.stringify(shown)).toContain('Did you get my mail?');
    await r.invoke(via, 'replies.approve', { id, seen: data.seen });
    expect(r.texts('t1')).toEqual(['Tuesday works.']);
  },
);

it('the yes counts for what was shown and nothing later, and never for a setting', async () => {
  const r = await rig();
  await r.heard('m1');
  const id = await r.hold();
  await r.left('out-1', { channelId: 'channel.slack', threadId: 'D1' });
  const first = (await r.show(id))?.seen;
  await r.left('out-2', { channelId: 'channel.gmail', threadId: 'g1' });
  expect(await r.approve(id, first)).toMatchObject({
    ok: false,
    reason: expect.stringContaining('our message out-2 on channel.gmail'),
  });
  const both = await r.show(id);
  expect(both?.out.map((one) => one.ref)).toEqual(['out-2', 'out-1']);
  // The same mark with nobody behind it: automatic sending waits.
  Object.assign(r.extra, { automatic: true });
  expect(await r.approve(id, both?.seen)).toMatchObject({ ok: false });
  Object.assign(r.extra, { automatic: false });
  expect(r.texts('t1')).toEqual([]);
  expect(await r.approve(id, both?.seen)).toMatchObject({ ok: true });
});

it('an answer between the yes and the send holds it again, and says so', async () => {
  let inBetween: (() => Promise<unknown>) | undefined;
  const r = await rig({ beforeGate: async () => void (await inBetween?.()) });
  await r.heard('m1');
  const id = await r.hold();
  await r.left('out-1', { channelId: 'channel.slack', threadId: 'D1' });
  const seen = (await r.show(id))?.seen;
  inBetween = () => r.heard('m2', { channelId: 'channel.slack', threadId: 'D1' });
  expect(await r.approve(id, seen)).toMatchObject({ ok: false });
  expect(await getHeldReply(r.store, id)).toMatchObject({
    state: 'held',
    stopReason: expect.stringContaining('a new message came in from this person on channel.slack'),
  });
  expect(r.texts('t1')).toEqual([]);
});

it('a send whose end nobody knows is shown and named too', async () => {
  const r = await rig();
  await r.heard('m1');
  const id = await r.hold();
  r.time.elapse(1_000);
  await r.store.install?.outgoing.adopt({
    sendId: 'snd_lost',
    receptionistId: r.store.receptionistId,
    channelId: 'channel.slack',
    purpose: 'reply',
    messageRef: 'rpl_lost',
    at: new Date(r.time.clock.now()).toISOString(),
    people: ['ct_1'],
  });
  const other = await r.hold('s2');
  const shown = await r.show(id);
  expect(shown?.out).toEqual([expect.objectContaining({ ref: 'rpl_lost', sendId: 'snd_lost' })]);
  expect(await r.approve(id)).toMatchObject({ ok: false });
  expect(await r.approve(other, shown?.seen)).toMatchObject({ ok: false });
  expect(await r.approve(id, shown?.seen)).toMatchObject({ ok: true });
});

it('with a record that cannot be read it names it, and no yes goes with that', async () => {
  const r = await rig();
  await r.heard('m1');
  const id = await r.hold();
  await r.addReceptionist('sales');
  writeFileSync(receptionistDbPath(r.home, 'sales'), 'not a database');
  const shown = await r.show(id);
  expect(shown?.unread).toEqual([expect.stringMatching(/^the record of sales could not be read/)]);
  expect(shown?.seen).toBeUndefined();
  expect(await r.approve(id)).toMatchObject({ ok: false, reason: expect.stringContaining('could not be read') });
  expect(r.texts('t1')).toEqual([]);
});

it('says that other mail was not read, for a person who has mail here', async () => {
  const r = await rig();
  await r.heard('m0', { channelId: 'channel.gmail', threadId: 'g1' });
  await r.heard('m1');
  expect((await r.show(await r.hold()))?.unread).toEqual([expect.stringMatching(/^Other mail with this person/)]);
});

it('the yes counts for the text it was shown with; one changed in the same yes is its own', async () => {
  const r = await rig();
  await r.heard('m1');
  const id = await r.hold();
  await r.left('out-1', { channelId: 'channel.slack', threadId: 'D1' });
  const seen = (await r.show(id))?.seen;
  await r.replies.edit(r.home, r.slug, id, 'Something else.');
  expect(await r.approve(id, seen)).toMatchObject({ ok: false });
  expect(r.texts('t1')).toEqual([]);
  const now = (await r.show(id))?.seen;
  expect(await r.replies.approve(r.home, r.slug, id, 'Wednesday works.', { seen: now as string })).toMatchObject({
    ok: true,
  });
  expect(r.texts('t1')).toEqual(['Wednesday works.']);
});
