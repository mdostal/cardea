// s46-gate (PANT-4339, D180): a reply that waited is judged by the message it answers. Whatever the person wrote after
// it, on any channel and to any receptionist, stops it until the approval names what the approver had seen; one that
// says nothing about it is refused; and what may be kept of a reply is settled when it is sent.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { approvedReply } from '../../src/core/human-review.js';
import { writeAudit } from '../../src/log/audit.js';
import { createGate } from '../../src/outgoing/gate.js';
import type { Outgoing } from '../../src/outgoing/message.js';
import { recordHeard } from '../../src/outgoing/record.js';
import { createRepliesService } from '../../src/replies/service.js';
import { dropHeldReply, getHeldReply, holdReply } from '../../src/replies/store.js';
import { tidyFinished } from '../../src/replies/tidy.js';
import { migrate } from '../../src/store/migrate.js';
import { RECEPTIONIST_MIGRATIONS } from '../../src/store/receptionist-store.js';
import { openStore } from '../../src/store/sqlite.js';
import { context, invoke } from '../calls-store/fixtures.js';
import { TEXT_CHANNEL_ID, type TextRigOptions, textRig } from '../channels/text/rig.js';

async function rig(opts: TextRigOptions = {}) {
  const r = await textRig({ ownSalt: true, ...opts });
  onTestFinished(() => r.close());
  const replies = createRepliesService({
    clock: r.time.clock,
    deliver: async (_slug, reply, text, how) => {
      await r.channel.sendReply?.(approvedReply(reply, text, how));
    },
  });
  const at = () => new Date(r.time.clock.now());
  /** The person writes; the channel's runner is left out, so that nothing answers it. */
  const wrote = async (ref: string, more: { channelId?: string; threadId?: string } = {}) => {
    r.time.elapse(1_000);
    const person = await r.store.get<{ id: string }>('select contact_id as id from message_record limit 1');
    await recordHeard(r.store, r.store.contactSalt ?? '', {
      contactId: person?.id ?? 'ct_1',
      channelId: TEXT_CHANNEL_ID,
      threadId: 't1',
      ref,
      at: at().toISOString(),
      ...more,
    });
    r.time.elapse(1_000);
  };
  const held = async (more: Partial<Parameters<typeof holdReply>[1]> = {}) => {
    const made = await holdReply(r.store, {
      sessionId: 's1',
      channelId: TEXT_CHANNEL_ID,
      threadId: 't1',
      inReplyTo: 'm1',
      contactId: 'ct_1',
      draftText: 'Tuesday works.',
      expireDays: 7,
      now: at(),
      ...more,
    });
    if (!made.ok) throw new Error(made.reason);
    return made.reply.id;
  };
  const approve = (id: string, seen?: string) =>
    replies.approve(r.home, r.slug, id, undefined, seen === undefined ? {} : { seen });
  return {
    ...r,
    gate: createGate(r.store, { now: r.time.clock.now }),
    replies,
    wrote,
    held,
    approve,
    show: (id: string) => replies.show(r.home, r.slug, id),
  };
}

it.each([
  ['in the same thread', {}],
  ['on another channel', { channelId: 'channel.gmail', threadId: 'g1' }],
])('a new message %s stops an old reply, until the approval names what was seen', async (_where, more) => {
  const r = await rig();
  await r.wrote('m1');
  const id = await r.held();
  await r.wrote('m2', more);
  const channel = 'channelId' in more ? more.channelId : TEXT_CHANNEL_ID;
  expect(await r.approve(id)).toMatchObject({
    ok: false,
    reason: expect.stringContaining(`Not sent: a new message came in from this person on ${channel} on `),
  });
  expect((await getHeldReply(r.store, id))?.stopReason).toMatch(/Read it first, then approve this again/);
  const shown = await r.show(id);
  expect(shown?.newer).toEqual([expect.objectContaining({ channelId: channel, other: false })]);
  // One more after they looked: that mark does not name it.
  await r.wrote('m3');
  expect(await r.approve(id, shown?.seen)).toMatchObject({ ok: false });
  expect(r.texts('t1')).toEqual([]);
  const again = await r.show(id);
  expect(again?.newer).toHaveLength(2);
  expect(await r.approve(id, again?.seen)).toMatchObject({ ok: true });
  expect(r.texts('t1')).toEqual(['Tuesday works.']);
});

it('a mark counts only as it was given: for that reply, that person and those messages', async () => {
  const r = await rig();
  await r.wrote('m1');
  const [first, second] = [await r.held(), await r.held({ sessionId: 's2' })];
  await r.wrote('m2');
  const honest = (await r.show(first))?.seen as string;
  const refused = async (id: string, mark?: string) =>
    expect(await r.approve(id, mark), String(mark)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('a new message came in'),
    });
  await refused(first);
  await refused(first, honest.replace(/-\d+/g, '-999999999999999'));
  // The numbers of an honest one, without its end.
  await refused(first, honest.split('_')[0]);
  // The one of another reply.
  await refused(second, honest);
  // The same reply, held for somebody else.
  await r.store.run("update held_replies set contact_id = 'ct_2' where id = ?", [first]);
  const ofAnother = (await r.show(first))?.seen as string;
  await r.store.run("update held_replies set contact_id = 'ct_1' where id = ?", [first]);
  await refused(first, ofAnother);
  // Honest, but they wrote once more.
  await r.wrote('m3');
  await refused(first, honest);
  expect(r.texts('t1')).toEqual([]);
  expect(await r.approve(first, (await r.show(first))?.seen)).toMatchObject({ ok: true });
});

it('an account linked after the mark was given is not covered by it', async () => {
  const r = await rig();
  await r.wrote('m1');
  const id = await r.held();
  // Somebody else, as far as is known: what they wrote is not shown.
  await recordHeard(r.store, r.store.contactSalt ?? '', {
    contactId: 'ct_9',
    channelId: 'channel.slack',
    threadId: 'D9',
    ref: 'x1',
    at: new Date(r.time.clock.now()).toISOString(),
  });
  const shown = await r.show(id);
  expect(shown?.newer).toEqual([]);
  await r.store.run(
    "insert into contact_links (alias_contact_id, contact_id, alias_kind, linked_by, created_at) values ('ct_9', 'ct_1', 'slack', 'operator', ?)",
    [new Date(r.time.clock.now()).toISOString()],
  );
  expect(await r.approve(id, shown?.seen)).toMatchObject({
    ok: false,
    reason: expect.stringContaining('a new message came in from this person on channel.slack'),
  });
  expect(await r.approve(id, (await r.show(id))?.seen)).toMatchObject({ ok: true });
});

it('a message that came in while the draft was written counts too, and one that answers nothing goes by its own time', async () => {
  const r = await rig();
  await r.wrote('m1');
  await r.wrote('m2');
  // Written for m1, held after m2 was heard.
  const late = await r.held({ inReplyTo: 'm1' });
  expect(await r.approve(late)).toMatchObject({ ok: false });
  await dropHeldReply(r.store, late);
  const first = await r.held({ inReplyTo: null });
  expect(await r.approve(first)).toMatchObject({ ok: true });
});

it('a held reply from before this version goes by the time it was written', async () => {
  const r = await rig();
  await r.wrote('m1');
  const id = await r.held({ inReplyTo: 'never-recorded' });
  await r.store.run('update held_replies set record_seq = null where id = ?', [id]);
  await r.wrote('m2');
  expect(await r.approve(id)).toMatchObject({ ok: false });
});

it('a message that does not say up to where the conversation was read is refused', async () => {
  const r = await rig();
  await r.wrote('m1');
  const forgotten = {
    purpose: 'reply',
    channelId: TEXT_CHANNEL_ID,
    thread: 't1',
    text: 'Hello.',
    to: { contactIds: ['ct_1'] },
  } as unknown as Outgoing;
  await expect(r.gate.send(forgotten, async () => undefined)).rejects.toThrow(/does not say up to where/);
  await expect(r.gate.send({ ...forgotten, replyId: 'rpl_gone' } as Outgoing, async () => undefined)).rejects.toThrow(
    /does not say up to where/,
  );
});

it('the page, the command and the API hand out the mark and take it', async () => {
  const r = await rig();
  await r.wrote('m1');
  const id = await r.held();
  await r.wrote('m2');
  const ctx = context({ ...r, services: { replies: r.replies } } as never);
  const shown = (await invoke(ctx, 'replies.show', { slug: r.slug, id })) as {
    newer: object[];
    seen: string;
  };
  expect(shown.newer).toEqual([{ channel: TEXT_CHANNEL_ID, at: expect.any(String) }]);
  await expect(invoke(ctx, 'replies.approve', { slug: r.slug, id })).rejects.toThrow(/a new message came in/);
  await expect(invoke(ctx, 'replies.approve', { slug: r.slug, id, seen: 'everything' })).rejects.toThrow();
  await invoke(ctx, 'replies.approve', { slug: r.slug, id, seen: shown.seen });
  expect(r.texts('t1')).toEqual(['Tuesday works.']);
});

const stopped = (r: Awaited<ReturnType<typeof rig>>, to: 'stopped' | 'recording' = 'stopped') =>
  writeAudit(r.store, {
    kind: 'recording_state_changed',
    actor: 'system',
    receptionistId: r.store.receptionistId,
    at: new Date(r.time.clock.now()).toISOString(),
    sessionId: 's1',
    from: to === 'stopped' ? 'recording' : 'stopped',
    to,
    reason: 'caller_request',
  });

it('after "stop recording" no words of a reply are kept, on the record or on the reply', async () => {
  const r = await rig();
  await r.wrote('m1');
  await r.store.run("update message_record set session_id = 's1', words = 'Tuesday?'");
  const id = await r.held({ keepWords: true });
  await stopped(r);
  expect(await r.approve(id)).toMatchObject({ ok: true });
  expect(r.texts('t1')).toEqual(['Tuesday works.']);
  const kept = JSON.stringify([
    await r.store.all("select * from message_record where direction = 'left'"),
    await r.store.all('select * from held_replies'),
  ]);
  expect(kept).toContain(id);
  expect(kept).not.toContain('Tuesday works');
  await r.wrote('m2');
  const dropped = await r.held({ inReplyTo: 'm2', draftText: 'Never mind.' });
  await dropHeldReply(r.store, dropped);
  expect((await getHeldReply(r.store, dropped))?.draftText).toBe('');
});

it('the words are kept as the policy said when it was written', async () => {
  const words = async (keepWords: boolean | undefined) => {
    const r = await rig();
    await r.wrote('m1');
    const id = await r.held(keepWords === undefined ? {} : { keepWords });
    await r.approve(id);
    const row = await r.store.get<{ words: string | null }>('select words from message_record where message_ref = ?', [
      id,
    ]);
    return row?.words ?? null;
  };
  expect(await Promise.all([words(true), words(false), words(undefined)])).toEqual(['Tuesday works.', null, null]);
});

it('the platform’s id of the thread goes once the reply is sent or dropped; the inbox still finds it', async () => {
  const r = await rig();
  await r.wrote('m1');
  const id = await r.held();
  expect((await getHeldReply(r.store, id))?.threadId).toBe('t1');
  await r.approve(id);
  const sent = await getHeldReply(r.store, id);
  expect(sent?.threadId).toMatch(/^th_/);
  expect(sent?.inReplyTo).toMatch(/^th_/);
  // The conversation is still found by it.
  await r.store.run("update message_record set words = 'Tuesday?' where direction = 'heard'");
  expect((await r.show(id))?.conversation.map((line) => line.text)).toContain('Tuesday?');
  await r.wrote('m2');
  const other = await r.held({ inReplyTo: 'm2' });
  await dropHeldReply(r.store, other);
  expect((await getHeldReply(r.store, other))?.threadId).toBe(sent?.threadId);
});

it('mail threads keep their id: it names nobody', async () => {
  const r = await rig();
  const id = await r.held({ channelId: 'channel.gmail:work', threadId: 'g1', inReplyTo: 'x' });
  await dropHeldReply(r.store, id);
  expect((await getHeldReply(r.store, id))?.threadId).toBe('g1');
});

/** Replies sent before the stop and one after, on a channel whose thread ids name nobody and on one where they do. */
it.each([
  ['mail', 'channel.gmail'],
  ['chat', TEXT_CHANNEL_ID],
])('an upgrade takes the words sent after "stop recording" off the record: %s', async (_name, channelId) => {
  const db = await openStore(':memory:');
  onTestFinished(() => db.close());
  const dir = mkdtempSync(join(tmpdir(), 'cardea-before-0091-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of readdirSync(RECEPTIONIST_MIGRATIONS))
    if (Number(name.slice(0, 4)) < 91) copyFileSync(join(RECEPTIONIST_MIGRATIONS, name), join(dir, name));
  await migrate(db, dir);
  const minute = (n: number) => `2026-03-01T10:0${n}:00.000Z`;
  const change = (session: string, n: number, to: 'stopped' | 'recording') =>
    writeAudit(db, {
      kind: 'recording_state_changed',
      actor: 'system',
      receptionistId: '0b8f5c1e-2f4e-4c55-9d1a-3a1f2f0c7d11',
      at: minute(n),
      sessionId: session,
      from: to === 'stopped' ? 'recording' : 'stopped',
      to,
      reason: 'caller_request',
    });
  const reply = (id: string, session: string, n: number, state: 'sent' | 'dropped' = 'sent') =>
    db.run(
      `insert into held_replies (id, session_id, channel_id, thread_id, contact_id, draft_text, edited_text, sent_text, state,
         created_at, updated_at, expires_at, sent_at, dropped_at) values (?, ?, ?, 't', 'ct_1', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        session,
        channelId,
        `${id} drafted`,
        `${id} edited`,
        state === 'sent' ? `${id} sent` : null,
        state,
        minute(0),
        minute(n),
        minute(9),
        state === 'sent' ? minute(n) : null,
        state === 'dropped' ? minute(n) : null,
      ],
    );
  await reply('before', 's1', 1);
  await change('s1', 2, 'stopped');
  await reply('after', 's1', 3);
  await reply('never', 's1', 4, 'dropped');
  await reply('meanwhile', 's2', 3);
  await change('s2', 2, 'stopped');
  await change('s2', 4, 'recording');
  await reply('again', 's2', 5);
  await migrate(db, RECEPTIONIST_MIGRATIONS);
  await tidyFinished(db, 'salt');
  const words = JSON.stringify([
    await db.all('select words from message_record'),
    await db.all('select draft_text, edited_text, sent_text from held_replies'),
  ]);
  for (const kept of ['before', 'again'])
    for (const how of ['drafted', 'edited', 'sent']) expect(words).toContain(`${kept} ${how}`);
  expect(words).not.toMatch(/(after|never|meanwhile) (drafted|edited|sent)/);
  expect(await db.all("select message_ref from message_record where kind = 'message'")).toHaveLength(4);
});

it('a start looks up each conversation by itself, not all of the audit rows for every reply', async () => {
  const r = await rig();
  const asked: string[] = [];
  const watched = { ...r.store, all: (sql: string, params?: unknown[]) => (asked.push(sql), r.store.all(sql, params)) };
  await tidyFinished(watched as typeof r.store, 'salt');
  expect(asked).toHaveLength(1);
  const plan = await r.store.all<{ detail: string }>(`explain query plan ${asked[0]}`);
  const audit = plan.map(({ detail }) => detail).filter((detail) => /\ba\b/.test(detail));
  expect(audit).toEqual([expect.stringMatching(/^SEARCH a USING .*audit_log_session/)]);
});
