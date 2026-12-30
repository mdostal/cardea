// s46-approve (PANT-4340): with Human Review on, the request carries what of ours is out on other channels, its yes counts
// for exactly that, and a refusal by the check before sending keeps the reply and files it again.
import { expect, it, onTestFinished } from 'vitest';
import { whyOf } from '../../src/adapters/send-approvals-human-review.js';
import { approvedReply } from '../../src/core/human-review.js';
import { recordHeard, recordLeft } from '../../src/outgoing/record.js';
import { reviewHeldReplies } from '../../src/replies/review.js';
import { reviewOf } from '../../src/replies/review-store.js';
import { readShown } from '../../src/replies/shown.js';
import { getHeldReply, holdReply } from '../../src/replies/store.js';
import { readSettings, writeSettings } from '../../src/settings/service.js';
import { TEXT_CHANNEL_ID, textRig } from '../channels/text/rig.js';
import { fakeService } from '../support/human-review.js';

const SLACK = { channelId: 'channel.slack', threadId: 'D1', contactId: 'ct_1' };

async function rig() {
  const r = await textRig({ ownSalt: true });
  onTestFinished(() => r.close());
  const salt = r.store.contactSalt ?? '';
  const { document } = await readSettings(r.store);
  await writeSettings(r.store, { ...document, human_review: { reply: true } });
  const now = () => new Date(r.time.clock.now());
  const later = () => {
    r.time.elapse(1_000);
    return now().toISOString();
  };
  const left = (ref: string, words?: string) =>
    recordLeft(r.store, salt, {
      ...SLACK,
      purpose: 'reply',
      ref,
      at: later(),
      ...(words === undefined ? {} : { words }),
    });
  await recordHeard(r.store, salt, {
    channelId: TEXT_CHANNEL_ID,
    threadId: 't1',
    contactId: 'ct_1',
    ref: 'm1',
    at: later(),
  });
  const made = await holdReply(r.store, {
    sessionId: 's1',
    channelId: TEXT_CHANNEL_ID,
    threadId: 't1',
    inReplyTo: 'm1',
    contactId: 'ct_1',
    draftText: 'Tuesday works.',
    expireDays: 7,
    now: now(),
  });
  if (!made.ok) throw new Error(made.reason);
  const hr = fakeService();
  const told: string[] = [];
  return {
    ...r,
    ...hr,
    told,
    id: made.reply.id,
    left,
    heard: (ref: string, on: object = {}) => recordHeard(r.store, salt, { ...SLACK, ref, at: later(), ...on }),
    tick: () =>
      reviewHeldReplies(r.store, {
        client: hr.client,
        sender: {
          content: async (reply) => ({ text: reply.editedText ?? reply.draftText, to: [reply.contactId] }),
          async send(reply, approved, how) {
            await r.channel.sendReply?.(approvedReply(reply, approved.text, how));
            return { text: approved.text };
          },
        },
        shown: (reply) => readShown(r.store, reply),
        notify: async (text) => void told.push(text),
        now,
      }),
  };
}

it('files what is out on other channels, and the yes there sends on top of it', async () => {
  const r = await rig();
  await r.left('out-1', 'Did you get my mail?');
  await r.tick();
  expect(r.asks).toEqual([
    expect.objectContaining({
      body: 'Tuesday works.',
      thread: expect.objectContaining({ unanswered: true }),
      elsewhere: {
        unanswered: [
          { channel: 'channel.slack', at: expect.any(String), byAnother: false, text: 'Did you get my mail?' },
        ],
        newer: [],
        unread: [],
      },
    }),
  ]);
  r.approve('req-1');
  await r.tick();
  expect(r.texts('t1')).toEqual(['Tuesday works.']);
  expect(r.results).toEqual([{ id: 'req-1', outcome: 'sent' }]);
});

it('a yes does not cover what went out after it was asked: the reply stays and is filed again with that', async () => {
  const r = await rig();
  await r.left('out-1');
  await r.tick();
  await r.left('out-2');
  r.approve('req-1');
  await r.tick();
  expect(r.texts('t1')).toEqual([]);
  expect(r.results).toEqual([
    { id: 'req-1', outcome: 'failed', note: expect.stringContaining('our message out-2 on channel.slack') },
  ]);
  expect(await getHeldReply(r.store, r.id)).toMatchObject({
    state: 'held',
    stopReason: expect.stringContaining('out-2'),
  });
  await r.tick();
  expect(r.asks).toHaveLength(2);
  expect(r.asks[1]?.elsewhere?.unanswered).toHaveLength(2);
  expect(r.asks[1]?.key).not.toBe(r.asks[0]?.key);
  r.approve('req-2');
  await r.tick();
  expect(r.texts('t1')).toEqual(['Tuesday works.']);
  expect((await reviewOf(r.store, r.id))?.state).toBe('done');
});

it('an answer on another channel after it was asked stops it too, and the next request says so', async () => {
  const r = await rig();
  await r.tick();
  await r.heard('m2');
  r.approve('req-1');
  await r.tick();
  expect(r.texts('t1')).toEqual([]);
  await r.tick();
  expect(r.asks[1]?.elsewhere?.newer).toEqual([{ channel: 'channel.slack', at: expect.any(String) }]);
});

it('names what they wrote since in the same conversation too, because its yes counts for that', async () => {
  const r = await rig();
  await r.tick();
  const again = { channelId: TEXT_CHANNEL_ID, threadId: 't1' };
  await r.heard('m2', again);
  await r.heard('m3', again);
  r.approve('req-1');
  await r.tick();
  expect(r.texts('t1')).toEqual([]);
  await r.tick();
  expect(r.asks[1]?.elsewhere?.newer).toHaveLength(2);
  expect(r.asks[1]?.elsewhere?.newer[0]?.channel).toBe(TEXT_CHANNEL_ID);
});

it('when more is open than a request can show, the notice names the ways out', async () => {
  const r = await rig();
  r.client.ask = async (ask) => {
    whyOf(ask);
    throw new Error('It fits.');
  };
  for (let n = 0; n < 45; n++) await r.left(`out-${n}`);
  await r.tick();
  expect(r.told).toEqual([
    expect.stringMatching(
      /as soon as they answer.*drop this reply.*turn Human Review off for this kind under Settings/,
    ),
  ]);
  await r.tick();
  expect(r.told).toHaveLength(1);
});
