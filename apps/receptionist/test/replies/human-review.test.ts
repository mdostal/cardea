// PANT-3807 (cardea#726): Human Review before Cardea sends in the owner's name. With `human_review.<kind>` on, a
// held reply is filed with its exact text, recipient and conversation; it goes out only after an approval for
// that exact text, once; a new message in the conversation voids the approval; an unreachable service sends
// nothing and tells the owner; the result is reported back and kept on the reply. With the setting off, the
// approve path works as before.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type ApprovalAsk,
  ApprovalError,
  type ApprovalOutcome,
  type ApprovalState,
  type ApprovalStatus,
  type ApprovalsClient,
  type HeldDraftContent,
  NotSentError,
} from '../../src/contracts/send-approvals.js';
import { HUMAN_REVIEW_REASON, type ReviewDeps, reviewHeldReplies, reviewNeeded } from '../../src/replies/review.js';
import { noteHeard, reviewOf, textHashOf } from '../../src/replies/review-store.js';
import { editHeldReply, getHeldReply, holdReply, type StoredHeldReply } from '../../src/replies/store.js';
import { readSettings, writeSettings } from '../../src/settings/service.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore, type Store } from '../../src/store/sqlite.js';

const CHANNEL = 'channel.telegram';
const THREAD = 'thread-0001';
const NOW = new Date('2026-12-29T10:00:00.000Z');

let store: Store;

beforeEach(async () => {
  store = await openStore(':memory:');
  await migrate(store, RECEPTIONIST_MIGRATIONS);
});
afterEach(async () => {
  await store.close();
});

async function turnOn(kinds: { reply?: boolean; new_message?: boolean }): Promise<void> {
  const { document } = await readSettings(store);
  await writeSettings(store, { ...document, human_review: kinds });
}

async function hold(text = 'Thanks, Tuesday at ten works.', inReplyTo: string | null = 'msg-1', channelId = CHANNEL) {
  await noteHeard(store, channelId, THREAD, 'msg-1', NOW);
  const held = await holdReply(store, {
    sessionId: 'sess-0001',
    channelId,
    threadId: THREAD,
    inReplyTo,
    contactId: 'contact-0001',
    draftText: text,
    expireDays: 7,
    now: NOW,
  });
  if (!held.ok) throw new Error(held.reason);
  return held.reply;
}

/** A Human Review that keeps every request in memory, approves on command and hands out once. */
function fakeService() {
  const asks: ApprovalAsk[] = [];
  const results: { id: string; outcome: ApprovalOutcome; note?: string }[] = [];
  const states = new Map<string, ApprovalState>();
  const bodies = new Map<string, ApprovalAsk>();
  const used = new Set<string>();
  const uses: { id: string; threadState: string }[] = [];
  let reachable = true;
  const reach = () => {
    if (!reachable) throw new ApprovalError('unreachable', 'Human Review could not be reached');
  };
  const statusOf = (id: string): ApprovalStatus => ({
    requestId: id,
    requestHash: `hash-${id}`,
    state: states.get(id) ?? 'pending',
  });
  const client: ApprovalsClient = {
    async ask(ask) {
      reach();
      asks.push(ask);
      const id = `req-${asks.length}`;
      bodies.set(id, ask);
      return statusOf(id);
    },
    async status(id) {
      reach();
      return statusOf(id);
    },
    async use(id, hash, threadState) {
      reach();
      uses.push({ id, threadState });
      if (hash !== `hash-${id}`) throw new ApprovalError('hash-mismatch', 'not that request');
      if (states.get(id) !== 'approved' || used.has(id)) throw new ApprovalError('not-approved', 'not approved');
      const ask = bodies.get(id);
      if (ask?.thread !== undefined && ask.thread.state !== threadState)
        throw new ApprovalError('thread-changed', 'the conversation changed');
      used.add(id);
      states.set(id, 'used');
      return { body: ask?.body ?? '', to: ask?.to ?? [], ...(ask?.subject ? { subject: ask.subject } : {}) };
    },
    async result(id, outcome, note) {
      reach();
      results.push({ id, outcome, ...(note === undefined ? {} : { note }) });
    },
  };
  return {
    client,
    asks,
    results,
    uses,
    approve: (id: string) => states.set(id, 'approved'),
    set: (id: string, state: ApprovalState) => states.set(id, state),
    down: () => {
      reachable = false;
    },
    up: () => {
      reachable = true;
    },
  };
}

function harness(client: ApprovalsClient | undefined, send?: ReviewDeps['sender']['send']) {
  const sent: { id: string; approved: HeldDraftContent }[] = [];
  const notices: string[] = [];
  const resumed: string[] = [];
  const deps: ReviewDeps = {
    client,
    sender: {
      async content(reply: StoredHeldReply) {
        return { text: reply.editedText ?? reply.draftText, to: [reply.contactId] };
      },
      send:
        send ??
        (async (reply, approved) => {
          sent.push({ id: reply.id, approved });
          return { text: approved.text };
        }),
    },
    notify: async (text) => {
      notices.push(text);
    },
    resume: (reply) => resumed.push(reply.id),
    now: () => NOW,
  };
  return { deps, sent, notices, resumed, tick: () => reviewHeldReplies(store, deps) };
}

describe('Human Review before sending (PANT-3807)', () => {
  it('files the exact text, recipient and conversation, and sends only after approval, once', async () => {
    await turnOn({ reply: true });
    const reply = await hold();
    const hr = fakeService();
    const h = harness(hr.client);

    await h.tick();
    expect(hr.asks).toHaveLength(1);
    const [ask] = hr.asks;
    expect(ask).toMatchObject({
      channel: CHANNEL,
      to: ['contact-0001'],
      body: 'Thanks, Tuesday at ten works.',
      contactType: 'other',
      thread: { id: THREAD, unanswered: false },
    });
    expect(ask?.why.length).toBeGreaterThanOrEqual(15);
    expect(ask?.key).toBe(`${reply.id}:${textHashOf('Thanks, Tuesday at ten works.').slice(0, 16)}`);
    expect((await getHeldReply(store, reply.id))?.reviewState).toBe('asked');

    // Pending: nothing leaves, however often the tick runs.
    await h.tick();
    await h.tick();
    expect(h.sent).toEqual([]);
    expect(hr.asks).toHaveLength(1);

    hr.approve('req-1');
    await h.tick();
    expect(h.sent).toEqual([
      { id: reply.id, approved: { text: 'Thanks, Tuesday at ten works.', to: ['contact-0001'] } },
    ]);
    await h.tick();
    await h.tick();
    expect(h.sent).toHaveLength(1);

    // The result goes back to Human Review and shows on the reply.
    expect(hr.results).toEqual([{ id: 'req-1', outcome: 'sent' }]);
    const after = await getHeldReply(store, reply.id);
    expect(after).toMatchObject({
      state: 'sent',
      sentText: 'Thanks, Tuesday at ten works.',
      reviewState: 'done',
      reviewOutcome: 'sent',
    });
    expect(h.resumed).toEqual([reply.id]);
  });

  it('asks again when one character changes, and never sends the old approval', async () => {
    await turnOn({ reply: true });
    const reply = await hold('See you at 10.');
    const hr = fakeService();
    const h = harness(hr.client);
    await h.tick();
    hr.approve('req-1');
    await editHeldReply(store, reply.id, 'See you at 11.', NOW);
    await h.tick();
    expect(h.sent).toEqual([]);
    expect(hr.asks.map((a) => a.body)).toEqual(['See you at 10.', 'See you at 11.']);
    expect(hr.asks[0]?.key).not.toBe(hr.asks[1]?.key);
    expect(hr.uses).toEqual([]);
    hr.approve('req-2');
    await h.tick();
    expect(h.sent.map((s) => s.approved.text)).toEqual(['See you at 11.']);
  });

  it('voids the approval when a new message arrives in the conversation first', async () => {
    await turnOn({ reply: true });
    const reply = await hold();
    const hr = fakeService();
    const h = harness(hr.client);
    await h.tick();
    await noteHeard(store, CHANNEL, THREAD, 'msg-2', NOW);
    hr.approve('req-1');
    await h.tick();
    expect(h.sent).toEqual([]);
    expect((await reviewOf(store, reply.id))?.state).toBe('thread_changed');
    expect((await getHeldReply(store, reply.id))?.state).toBe('held');
    expect(h.notices.some((n) => n.includes('no longer counts'))).toBe(true);
    await h.tick();
    expect(h.sent).toEqual([]);
  });

  it('never files a draft that a newer message already overtook', async () => {
    await turnOn({ reply: true });
    const reply = await hold();
    await noteHeard(store, CHANNEL, THREAD, 'msg-2', NOW);
    const hr = fakeService();
    const h = harness(hr.client);
    await h.tick();
    expect(hr.asks).toEqual([]);
    expect((await reviewOf(store, reply.id))?.state).toBe('stale');
  });

  it('sends nothing and tells the owner once when Human Review cannot be reached, then files it when it can', async () => {
    await turnOn({ reply: true });
    const reply = await hold();
    const hr = fakeService();
    hr.down();
    const h = harness(hr.client);
    await h.tick();
    await h.tick();
    expect(h.sent).toEqual([]);
    expect((await reviewOf(store, reply.id))?.state).toBe('unavailable');
    expect(h.notices.filter((n) => n.includes('could not be reached'))).toHaveLength(1);
    hr.up();
    await h.tick();
    expect(hr.asks).toHaveLength(1);
    expect((await reviewOf(store, reply.id))?.state).toBe('asked');
  });

  it('sends nothing without an approvals adapter, and tells the owner', async () => {
    await turnOn({ reply: true });
    const reply = await hold();
    const h = harness(undefined);
    await h.tick();
    expect(h.sent).toEqual([]);
    expect((await reviewOf(store, reply.id))?.state).toBe('unavailable');
    expect(h.notices).toHaveLength(1);
  });

  it('keeps the approval unused when Human Review drops out between approval and use', async () => {
    await turnOn({ reply: true });
    const reply = await hold();
    const hr = fakeService();
    const h = harness(hr.client);
    await h.tick();
    hr.approve('req-1');
    const use = hr.client.use;
    hr.client.use = async () => {
      throw new ApprovalError('unreachable', 'gone');
    };
    await h.tick();
    expect(h.sent).toEqual([]);
    expect((await reviewOf(store, reply.id))?.state).toBe('asked');
    hr.client.use = use;
    await h.tick();
    expect(h.sent).toHaveLength(1);
  });

  it('reports failed when the channel refuses before sending, and unknown (never retried) when a send throws', async () => {
    await turnOn({ reply: true });
    const refused = await hold('One.');
    const hr = fakeService();
    const h = harness(hr.client, async () => {
      throw new NotSentError('the draft changed in the mailbox');
    });
    await h.tick();
    hr.approve('req-1');
    await h.tick();
    expect(hr.results).toEqual([
      { id: 'req-1', outcome: 'failed', note: 'Not sent: the draft changed in the mailbox' },
    ]);
    expect(await getHeldReply(store, refused.id)).toMatchObject({
      state: 'dropped',
      dropReason: 'human_review_not_sent',
      reviewOutcome: 'failed',
    });

    const store2 = store;
    let calls = 0;
    const unknown = await holdReply(store2, {
      sessionId: 'sess-0002',
      channelId: CHANNEL,
      threadId: 'thread-0002',
      inReplyTo: null,
      contactId: 'contact-0002',
      draftText: 'Two.',
      expireDays: 7,
      now: NOW,
    });
    if (!unknown.ok) throw new Error(unknown.reason);
    const h2 = harness(hr.client, async () => {
      calls++;
      throw new Error('socket hang up');
    });
    await h2.tick();
    hr.approve('req-2');
    await h2.tick();
    await h2.tick();
    expect(calls).toBe(1);
    expect(hr.results.at(-1)).toMatchObject({ id: 'req-2', outcome: 'unknown' });
    expect(await getHeldReply(store, unknown.reply.id)).toMatchObject({
      state: 'dropped',
      dropReason: 'human_review_send_unknown',
      reviewOutcome: 'unknown',
    });
  });

  it('drops a denied reply and records it', async () => {
    await turnOn({ reply: true });
    const reply = await hold();
    const hr = fakeService();
    const h = harness(hr.client);
    await h.tick();
    hr.set('req-1', 'denied');
    await h.tick();
    expect(h.sent).toEqual([]);
    expect(await getHeldReply(store, reply.id)).toMatchObject({
      state: 'dropped',
      dropReason: 'human_review_denied',
      reviewState: 'denied',
    });
  });

  it('files a new message without a conversation, and only the kinds that are on', async () => {
    await turnOn({ new_message: true });
    const reply = await hold('Hello there.', null);
    const dispatch = await holdReply(store, {
      sessionId: 'sess-0003',
      channelId: CHANNEL,
      threadId: 'thread-0003',
      inReplyTo: 'dispatch:abc',
      contactId: 'contact-0003',
      draftText: 'A first message.',
      expireDays: 7,
      now: NOW,
    });
    if (!dispatch.ok) throw new Error(dispatch.reason);
    const hr = fakeService();
    const h = harness(hr.client);
    await h.tick();
    expect(hr.asks).toHaveLength(1);
    expect(hr.asks[0]?.body).toBe('A first message.');
    expect(hr.asks[0]?.thread).toBeUndefined();
    expect(await reviewNeeded(store, reply)).toBe(false);
    hr.approve('req-1');
    await h.tick();
    expect(hr.uses).toEqual([{ id: 'req-1', threadState: 'none' }]);
    expect(h.sent.map((s) => s.id)).toEqual([dispatch.reply.id]);
  });

  it('never asks in the conversation: notices go only to the operator, and nothing is sent into the thread before approval', async () => {
    await turnOn({ reply: true });
    await hold();
    const hr = fakeService();
    const h = harness(hr.client);
    await h.tick();
    expect(h.sent).toEqual([]);
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toContain('Human Review');
  });

  it('does nothing with the settings off, and leaves manual and mailbox-draft channels alone', async () => {
    const reply = await hold();
    const hr = fakeService();
    const h = harness(hr.client);
    await h.tick();
    expect(hr.asks).toEqual([]);
    expect(await reviewNeeded(store, reply)).toBe(false);
    expect((await getHeldReply(store, reply.id))?.reviewState).toBeNull();

    await turnOn({ reply: true });
    expect(await reviewNeeded(store, reply)).toBe(true);
    expect(await reviewNeeded(store, { ...reply, channelId: 'channel.dm-bridge' })).toBe(false);
    expect(await reviewNeeded(store, { ...reply, channelId: 'channel.imap:office' })).toBe(false);
    expect(HUMAN_REVIEW_REASON).toContain('Human Review');
  });
});
