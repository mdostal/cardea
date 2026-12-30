import { expect, it } from 'vitest';
import { claimHeldReplyForSend, dropHeldReply, holdReply, markHeldReplySent } from '../../../../src/replies/store.js';
import { changeTrust, trustList } from '../../../../src/replies/trust.js';
import type { Store } from '../../../../src/store/sqlite.js';
import { setThreadOwner } from '../../../../src/threads/owners.js';
import { createTriage, mailTriage } from '../../../../src/triage/index.js';
import { claimReport, dailyReport, reportText } from '../../../../src/triage/report.js';
import { incoming } from '../../../support/fake-gmail.js';
import { fakeDomains } from '../../../triage/fixtures.js';
import { mailRig } from './rig.js';

const key = { route: 'request_context_first', kind: 'text' };
const triage = (store: Store, connection: string) =>
  mailTriage({
    store,
    connection,
    triage: createTriage({ domains: fakeDomains({ 'example.com': 1200 }), freeMailDomains: [] }),
  });
const day = () => new Date().toISOString().slice(0, 10);

it('counts one outcome per original route, restarts the streak and never self-promotes', async ({ onTestFinished }) => {
  const r = await mailRig(undefined, {}, undefined, { triage });
  onTestFinished(() => r.close());
  const [held] = await r.replies();
  if (!held) throw new Error('Missing draft');
  const db = r.store;
  expect((await dailyReport(db, day())).waiting).toBe(1);
  await dropHeldReply(db, held.id);
  await dropHeldReply(db, held.id);
  const send = async (text: string, sent = text) => {
    const h = await holdReply(db, { ...held, stopReason: undefined, draftText: text, expireDays: 1 });
    if (!h.ok) throw new Error(h.reason);
    await claimHeldReplyForSend(db, h.reply.id);
    await markHeldReplySent(db, h.reply.id, sent);
  };
  await send('Hello');
  await send('Hello', 'Edited');
  await send('https://example.com');
  for (let i = 0; i < 4; i++) await send('Thanks');
  expect(await changeTrust(db, key, true)).toBe(false);
  await send('Thanks');
  expect(await trustList(db)).toMatchObject([
    { kind: 'link', clean: 1, suggest: false },
    { ...key, approved: 6, clean: 5, dropped: 1, edited: 1, promoted: false, suggest: true },
  ]);
  expect(await changeTrust(db, key, true)).toBe(true);
  expect(await changeTrust(db, key, false)).toBe(true);
  expect((await trustList(db))[1]?.promoted).toBe(false);
  const summary = await claimReport(db, day());
  expect(summary?.routes).toContainEqual({ route: key.route, count: 1 });
  expect(summary && reportText(summary, 'http://localhost/')).toContain('http://localhost/ui/replies');
  expect(await claimReport(db, day())).toBeUndefined();
});

it.for(['send', 'guard', 'edited', 'recipient', 'demote', 'approve_before_send', 'unearned'])(
  'auto-screen routing with %s',
  async (mode, { onTestFinished }) => {
    let demote: () => Promise<boolean>;
    const r = await mailRig(
      (fake) => {
        if (mode === 'edited') fake.edited = { text: 'Changed' };
        if (mode === 'recipient') fake.edited = { to: 'other@example.com' };
      },
      {},
      undefined,
      {
        triage,
        autonomy: () => (mode === 'approve_before_send' ? mode : 'auto_screen'),
        before: async ({ store }) => {
          await store.run('INSERT INTO reply_trust(route,kind,approved,clean,promoted) VALUES(?,?,5,5,?)', [
            key.route,
            key.kind,
            Number(mode !== 'unearned'),
          ]);
          if (mode === 'demote') demote = () => changeTrust(store, key, false);
        },
        outbound: async () => {
          if (mode === 'demote') await demote();
          return mode !== 'guard';
        },
      },
    );
    onTestFinished(() => r.close());
    expect(r.errors).toEqual([]);
    // Even an earned kind waits: only this thread was read, not the other mail with the person (s46-gate, D179).
    expect(r.fake.sent).toEqual([]);
    const [held] = await r.replies();
    expect(held?.state).toBe('held');
    if (mode === 'send') expect(held?.stopReason).toMatch(/^Not sent by itself: only this thread was read/);
    expect((await trustList(r.store))[0]?.approved).toBe(5);
    expect((await dailyReport(r.store, day())).automatic).toBe(0);
  },
);

it('observes and alerts on another sender after a dispatch handoff', async ({ onTestFinished }) => {
  const r = await mailRig(
    (fake) => {
      fake.messages = [{ ...incoming('Sent', 'm0', ['SENT']), internalDate: '1700000000000' }, incoming()];
    },
    {},
    undefined,
    {
      before: async ({ store }) => {
        await setThreadOwner(store, {
          connection: 'channel.gmail',
          thread: 'thread1',
          owner: 'cardea',
          by: 'dispatch',
          at: new Date(0),
        });
      },
    },
  );
  onTestFinished(() => r.close());
  expect(r.fake.drafts).toEqual([]);
  expect(r.ofType('inbound.handoff_mismatch')).toHaveLength(1);
});
