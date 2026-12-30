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
import { contentHashOf, noteHeard, reviewOf, threadStateOf } from '../../src/replies/review-store.js';
import {
  claimHeldReplyForSend,
  editHeldReply,
  getHeldReply,
  holdReply,
  markHeldReplySent,
  type StoredHeldReply,
} from '../../src/replies/store.js';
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
    expect(ask?.key).toBe(
      `${reply.id}:${contentHashOf({ text: 'Thanks, Tuesday at ten works.', to: ['contact-0001'] }).slice(0, 16)}`,
    );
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

  it('keeps no account of a chat platform in what it notes, and still knows a newer message', async () => {
    await noteHeard(store, 'channel.telegram', '7000001', '7000001:8', NOW);
    await noteHeard(store, 'channel.gmail', 'thread-9', 'mail-9', NOW);
    const rows = await store.all<{ thread_id: string }>('select * from thread_heard');
    expect(JSON.stringify(rows)).not.toContain('7000001');
    expect(rows.map((row) => row.thread_id)).toContain('thread-9');
    const heard = await threadStateOf(store, 'channel.telegram', '7000001');
    expect([heard.any, heard.newerThan('7000001:8'), heard.newerThan('7000001:7')]).toEqual([true, false, true]);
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

  describe('review findings on PR #735 (PANT-4098)', () => {
    /** A dispatch mail held in THREAD, as Gmail's compose holds it: nothing heard first. */
    async function holdDispatch(text: string, session: string) {
      const held = await holdReply(store, {
        sessionId: session,
        channelId: CHANNEL,
        threadId: THREAD,
        inReplyTo: `dispatch:${session}`,
        contactId: 'contact-0001',
        draftText: text,
        expireDays: 7,
        now: NOW,
      });
      if (!held.ok) throw new Error(held.reason);
      return held.reply;
    }

    it('files a dispatch follow-up with its earlier conversation, and a reply in the thread voids its approval', async () => {
      await turnOn({ new_message: true });
      const first = await holdDispatch('Hello, would a call next week suit you?', 'dispatch:item-1:a');
      const claim = await claimHeldReplyForSend(store, first.id, { now: NOW });
      if (!claim.ok) throw new Error(claim.reason);
      await markHeldReplySent(store, first.id, 'Hello, would a call next week suit you?', NOW);
      const follow = await holdDispatch('Just following up on my note.', 'dispatch:item-1:b');
      const hr = fakeService();
      const h = harness(hr.client);

      await h.tick();
      expect(hr.asks).toHaveLength(1);
      const [ask] = hr.asks;
      expect(ask?.thread?.id).toBe(THREAD);
      expect(ask?.thread?.messages.map((m) => m.text)).toEqual(['Hello, would a call next week suit you?']);
      expect(ask?.why).toContain('follow-up');

      // The person answers after it was filed; the owner approves anyway.
      await noteHeard(store, CHANNEL, THREAD, 'msg-reply', NOW);
      hr.approve('req-1');
      await h.tick();
      expect(h.sent).toEqual([]);
      expect((await reviewOf(store, follow.id))?.state).toBe('thread_changed');
    });

    it('a first dispatch mail filed as a new conversation is not sent once someone wrote in its thread', async () => {
      await turnOn({ new_message: true });
      const first = await holdDispatch('Hello, would a call next week suit you?', 'dispatch:item-2:a');
      const hr = fakeService();
      const h = harness(hr.client);
      await h.tick();
      expect(hr.asks[0]?.thread).toBeUndefined();

      await noteHeard(store, CHANNEL, THREAD, 'msg-early', NOW);
      hr.approve('req-1');
      await h.tick();
      expect(h.sent).toEqual([]);
      expect(hr.uses).toEqual([]);
      expect((await reviewOf(store, first.id))?.state).toBe('thread_changed');
      expect(h.notices.at(-1)).toContain('no longer counts');
    });

    it('a subject changed after filing is asked for again, never sent on the old approval', async () => {
      await turnOn({ reply: true });
      const reply = await hold();
      const hr = fakeService();
      const h = harness(hr.client);
      let subject = 'Tuesday';
      h.deps.sender.content = async (r) => ({ text: r.draftText, to: [r.contactId], subject });

      await h.tick();
      expect(hr.asks[0]?.subject).toBe('Tuesday');
      subject = 'Tuesday, and my bank details';
      hr.approve('req-1');
      await h.tick();
      expect(h.sent).toEqual([]);
      expect(hr.asks).toHaveLength(2);
      expect(hr.asks[1]?.subject).toBe('Tuesday, and my bank details');
      expect((await reviewOf(store, reply.id))?.textHash).toBe(
        contentHashOf({ text: reply.draftText, to: [reply.contactId], subject }),
      );
    });

    it('a recipient added after filing is asked for again', async () => {
      await turnOn({ reply: true });
      await hold();
      const hr = fakeService();
      const h = harness(hr.client);
      let to = ['contact-0001'];
      h.deps.sender.content = async (r) => ({ text: r.draftText, to });
      await h.tick();
      to = ['contact-0001', 'someone-else'];
      hr.approve('req-1');
      await h.tick();
      expect(h.sent).toEqual([]);
      expect(hr.asks).toHaveLength(2);
    });

    it('a draft with an attachment is never filed', async () => {
      await turnOn({ reply: true });
      const reply = await hold();
      const hr = fakeService();
      const h = harness(hr.client);
      h.deps.sender.content = async (r) => ({ text: r.draftText, to: [r.contactId], attachments: 1 });
      await h.tick();
      expect(hr.asks).toEqual([]);
      expect((await reviewOf(store, reply.id))?.state).toBe('refused');
      expect(h.notices[0]).toContain('attachment');
    });

    it('a draft that cannot be read once is read again: a filed request keeps waiting and is sent after', async () => {
      await turnOn({ reply: true });
      const reply = await hold();
      const hr = fakeService();
      const h = harness(hr.client);
      const read = h.deps.sender.content;
      await h.tick();
      hr.approve('req-1');
      h.deps.sender.content = async () => {
        throw new Error('ETIMEDOUT secret-host:443');
      };
      await h.tick();
      expect(h.sent).toEqual([]);
      expect((await reviewOf(store, reply.id))?.state).toBe('asked');
      expect(h.notices.join(' ')).not.toContain('ETIMEDOUT');
      h.deps.sender.content = read;
      await h.tick();
      expect(h.sent.map((s) => s.id)).toEqual([reply.id]);
    });

    it('a draft that cannot be read before filing is "unavailable", without the raw error, and filed later', async () => {
      await turnOn({ reply: true });
      const reply = await hold();
      const hr = fakeService();
      const h = harness(hr.client);
      const read = h.deps.sender.content;
      h.deps.sender.content = async () => {
        throw new Error('ETIMEDOUT secret-host:443');
      };
      await h.tick();
      expect((await reviewOf(store, reply.id))?.state).toBe('unavailable');
      expect(h.notices[0]).not.toContain('ETIMEDOUT');
      h.deps.sender.content = read;
      await h.tick();
      expect(hr.asks).toHaveLength(1);
    });
  });
});
