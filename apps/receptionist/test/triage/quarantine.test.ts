// PANT-2942 (S13.7, G23, G28): the quarantine store and the triage record. A quarantined message is
// stored with its signals, publishes `triage.routed` and `triage.quarantined` (schema-valid, no text),
// never gets a draft or a send, and once released is triaged again without the quarantine.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventBus } from '../../src/events/bus.js';
import {
  type ConversationEvent,
  ConversationEventSchema,
  dataSchemaFindings,
  EVENT_SCHEMAS,
} from '../../src/events/types.js';
import { claimHeldReplyForSend, getHeldReply, holdReply, QUARANTINED_REPLY_REASON } from '../../src/replies/store.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore, type Store } from '../../src/store/sqlite.js';
import {
  createTriage,
  getQuarantined,
  listQuarantine,
  releaseQuarantined,
  threadQuarantined,
  triageMessage,
} from '../../src/triage/index.js';
import type { TriageInput } from '../../src/triage/types.js';
import { ESTABLISHED, FREE_MAIL, fakeDomains, knownClient, partnerOnFreeMail, youngDomainNoSpf } from './fixtures.js';

let store: Store;
let events: ConversationEvent[];
let publish: (e: Parameters<ReturnType<typeof createEventBus>['publish']>[0]) => unknown;
const session = {
  scopeId: 'rcpt-studio',
  sessionId: 'sess-0001',
  channel: { id: 'channel.gmail', kind: 'message' as const },
};
const triage = createTriage({ domains: fakeDomains(ESTABLISHED), freeMailDomains: [FREE_MAIL] });
const run = (input: TriageInput) => triageMessage({ triage, store, publish, session }, input);

beforeEach(async () => {
  store = await openStore(':memory:');
  await migrate(store, RECEPTIONIST_MIGRATIONS);
  const bus = createEventBus({ clock: { now: () => 1_765_000_000_000 } });
  events = [];
  bus.subscribeAll((e) => events.push(e));
  publish = (e) => bus.publish(e);
});
afterEach(async () => {
  await store.close();
});

const draft = (thread: string, sessionId = 'sess-0001') =>
  holdReply(store, {
    sessionId,
    channelId: 'channel.gmail',
    threadId: thread,
    contactId: 'contact-0001',
    draftText: 'Thanks for reaching out.',
    expireDays: 7,
  });

describe('quarantine', () => {
  it('GWT1: stores the impersonator with its signals, publishes both events, and no draft exists', async () => {
    const input = partnerOnFreeMail('fail');
    const out = await run(input);
    expect(out.decision.route).toBe('quarantine_scam');
    expect(out.quarantineId).toMatch(/^qrn_[0-9a-f]{16}$/);

    const [entry] = await listQuarantine(store);
    expect(entry).toMatchObject({
      id: out.quarantineId,
      channelId: 'channel.gmail',
      threadId: 'thread-partner',
      messageId: 'msg-0001',
      senderAddress: 'avery.stone@freemail.example',
      state: 'quarantined',
      knownContact: false,
    });
    expect(entry?.signals.map((s) => s.signal)).toContain('impersonation');
    expect(entry?.excerpt).toContain('Northbridge Partners');

    expect(events.map((e) => e.type)).toEqual(['triage.routed', 'triage.quarantined']);
    for (const e of events) expect(ConversationEventSchema.safeParse(e).success).toBe(true);
    expect(events[0]?.data).toMatchObject({ route: 'quarantine_scam', verified: false, held: false });
    expect(events[1]?.data).toEqual({
      quarantineId: out.quarantineId,
      signals: ['impersonation'],
      knownContact: false,
    });
    // The events carry ids and enums only: nothing the sender wrote.
    expect(JSON.stringify(events)).not.toMatch(/Northbridge|avery|freemail/i);

    expect(await threadQuarantined(store, 'channel.gmail', 'thread-partner')).toBe(true);
    expect(await draft('thread-partner')).toEqual({ ok: false, reason: QUARANTINED_REPLY_REASON });
    expect(await store.all('SELECT id FROM held_replies')).toEqual([]);
  });

  it('GWT2: a fraud domain is stored with its signal; the same message again keeps one entry', async () => {
    const first = await run(youngDomainNoSpf());
    const again = await run(youngDomainNoSpf());
    expect(again.quarantineId).toBe(first.quarantineId);
    const entries = await listQuarantine(store);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.signals.map((s) => s.signal)).toContain('fraud_domain');
  });

  it('drops a reply drafted before the quarantine and refuses to send it', async () => {
    const held = await draft('thread-partner');
    if (!held.ok) throw new Error(held.reason);
    await run(partnerOnFreeMail());
    expect(await getHeldReply(store, held.reply.id)).toMatchObject({ state: 'dropped', dropReason: 'quarantined' });
    expect(await claimHeldReplyForSend(store, held.reply.id)).toMatchObject({ ok: false });
  });

  it('refuses to send a held reply while its thread is quarantined', async () => {
    const held = await draft('thread-partner');
    if (!held.ok) throw new Error(held.reason);
    // Quarantined by another message of the same thread, after the draft was held.
    await store.run(
      `INSERT INTO quarantine (id, channel_id, thread_id, message_id, sender_address, excerpt, signals_json, notes_json, state, quarantined_at)
       VALUES ('qrn_0000000000000001', 'channel.gmail', 'thread-partner', 'msg-x', 'x@freemail.example', '', '[]', '[]', 'quarantined', '2026-12-14T00:00:00Z')`,
    );
    expect(await claimHeldReplyForSend(store, held.reply.id)).toEqual({ ok: false, reason: QUARANTINED_REPLY_REASON });
  });

  it('flags a quarantined known contact so it reaches the operator at once', async () => {
    const out = await run(knownClient({ body: 'Please send the verification code and your bank details today.' }));
    expect(events.at(-1)?.data).toMatchObject({
      quarantineId: out.quarantineId,
      knownContact: true,
      signals: ['harvesting'],
    });
  });

  it('a released thread is triaged again without the quarantine, and an unverified sender still cannot escalate', async () => {
    const out = await run(partnerOnFreeMail());
    if (!out.quarantineId) throw new Error('not quarantined');
    expect(await releaseQuarantined(store, out.quarantineId, 'operator')).toMatchObject({
      ok: true,
      entry: { state: 'released', releasedBy: 'operator' },
    });
    expect(await releaseQuarantined(store, out.quarantineId, 'operator')).toEqual({
      ok: false,
      reason: 'already_released',
    });
    expect(await releaseQuarantined(store, 'qrn_missing', 'operator')).toEqual({ ok: false, reason: 'not_found' });
    expect(await threadQuarantined(store, 'channel.gmail', 'thread-partner')).toBe(false);

    const next = await run({ ...partnerOnFreeMail(), messageId: 'msg-0002' });
    expect(next.decision.route).toBe('request_context_first');
    expect(next.quarantineId).toBeUndefined();
    expect(next.decision.notes).toContain('The operator released this thread from quarantine.');
    expect((await draft('thread-partner')).ok).toBe(true);
    expect((await getQuarantined(store, out.quarantineId))?.state).toBe('released');
  });

  it('routes without quarantine publish triage.routed only', async () => {
    const out = await run(knownClient());
    expect(out.decision.route).toBe('escalate_or_book');
    expect(events.map((e) => e.type)).toEqual(['triage.routed']);
    expect(await listQuarantine(store)).toEqual([]);
  });

  it('the triage event schemas hold no free text', () => {
    for (const type of ['triage.routed', 'triage.quarantined'] as const) {
      expect(dataSchemaFindings(EVENT_SCHEMAS[type].data)).toEqual([]);
    }
  });
});
