// PANT-2937: a Gmail connection listens in every audience. A message Cardea may not draft for (the
// connection observes, the operator or another tool answers the thread, it is Spam, somebody is
// drafting in it) joins its thread's text session and is published as heard; no model turn runs,
// nothing is drafted and no fixed line is sent.
import { expect, it } from 'vitest';
import { setThreadOwner } from '../../../../src/threads/owners.js';
import { incoming } from '../../../support/fake-gmail.js';
import { mailRig } from './rig.js';

/** The operator's own reply to m1, sent from Gmail, not a draft of Cardea's. */
function operatorReply() {
  const sent = incoming('I will call you.', 'm2', ['SENT']);
  sent.payload.headers = [
    { name: 'From', value: 'Operator <operator@example.com>' },
    { name: 'Subject', value: 'Re: Question' },
    { name: 'Message-ID', value: '<m2@example.com>' },
    { name: 'In-Reply-To', value: '<m1@example.com>' },
  ];
  return sent;
}

it('PANT-2937 given a thread the operator already replied to, a new inbound is observed (session, events) and no draft is written', async ({
  onTestFinished,
}) => {
  const r = await mailRig((f) => {
    f.messages = [incoming('First question', 'm1'), operatorReply(), incoming('A follow-up', 'm3')];
  });
  onTestFinished(() => r.close());
  expect(r.errors).toEqual([]);
  // A session, with the message heard in it.
  expect(r.ofType('session.started')).toHaveLength(1);
  const heard = r.ofType('turn.heard');
  expect(heard).toHaveLength(1);
  expect(heard[0]?.untrusted?.text?.text).toBe('A follow-up');
  expect(r.ofType('channel.note').map((e) => e.data)).toEqual([{ note: 'observed', why: 'operator' }]);
  expect(r.ofType('thread.owner_changed').map((e) => e.data)).toEqual([
    { owner: 'operator', from: 'none', by: 'detected' },
  ]);
  expect(r.ofType('thread.owner_changed')[0]?.sessionId).toBe(heard[0]?.sessionId);
  // Never drafted: no model turn, no write, nothing held.
  expect(r.model.requests).toHaveLength(0);
  expect(r.fake.writes).toEqual([]);
  expect(await r.replies()).toEqual([]);
  expect(await r.owners()).toMatchObject([
    { connection: 'channel.gmail', thread: 'thread1', owner: 'operator', set_by: 'detected' },
  ]);
});

it('PANT-2937 a thread handed to cardea is drafted for even though the operator wrote in it', async ({
  onTestFinished,
}) => {
  const r = await mailRig(
    (f) => {
      f.messages = [incoming('First question', 'm1'), operatorReply(), incoming('A follow-up', 'm3')];
    },
    {},
    undefined,
    {
      before: async (rig) => {
        await setThreadOwner(rig.store, {
          connection: 'channel.gmail',
          thread: 'thread1',
          owner: 'cardea',
          by: 'operator',
        });
      },
    },
  );
  onTestFinished(() => r.close());
  expect(r.errors).toEqual([]);
  expect(r.model.requests).toHaveLength(1);
  expect(r.fake.writes).toEqual(['drafts']);
  expect(r.ofType('thread.owner_changed').map((e) => e.data)).toEqual([
    { owner: 'cardea', from: 'none', by: 'operator' },
  ]);
});

it('PANT-2937 a sent draft of Cardea’s does not hand the thread to the operator', async ({ onTestFinished }) => {
  const r = await mailRig();
  onTestFinished(() => r.close());
  expect(r.fake.writes).toEqual(['drafts']);
  // The operator sends Cardea's draft as it was; the guest answers.
  r.fake.exists = false;
  const sent = operatorReply();
  sent.id = 'm2';
  sent.internalDate = String(r.time.clock.now());
  r.time.elapse(1_000);
  r.fake.messages.push(sent, incoming('Thanks, and one more thing', 'm3'));
  await r.advance();
  expect(r.errors).toEqual([]);
  expect(r.ofType('turn.heard').map((e) => e.untrusted?.text?.text)).toEqual(['Hello', 'Thanks, and one more thing']);
  expect(r.fake.writes).toEqual(['drafts', 'drafts']);
  expect(await r.owners()).toEqual([]);
});

it('PANT-2937 with audience operator_only the connection observes: sessions and events, no draft, no line', async ({
  onTestFinished,
}) => {
  const r = await mailRig(undefined, {}, undefined, { audience: 'operator_only' });
  onTestFinished(() => r.close());
  expect(r.errors).toEqual([]);
  expect(r.ofType('session.started')).toHaveLength(1);
  expect(r.ofType('turn.heard')).toHaveLength(1);
  expect(r.ofType('channel.note').map((e) => e.data)).toEqual([{ note: 'observed', why: 'observe_only' }]);
  expect(r.model.requests).toHaveLength(0);
  expect(r.fake.writes).toEqual([]);
  // Read once: the next poll does not hand the same message over again.
  await r.advance();
  expect(r.ofType('turn.heard')).toHaveLength(1);
});

it('PANT-2937 Spam is read into a session for later scam records and never drafted', async ({ onTestFinished }) => {
  const r = await mailRig((f) => {
    f.messages = [incoming('You won a prize', 'm1', ['SPAM'])];
  });
  onTestFinished(() => r.close());
  expect(r.errors).toEqual([]);
  expect(r.ofType('channel.note').map((e) => e.data)).toEqual([{ note: 'observed', why: 'spam' }]);
  expect(r.model.requests).toHaveLength(0);
  expect(r.fake.writes).toEqual([]);
});

it('PANT-2937 a thread another tool answers is observed', async ({ onTestFinished }) => {
  const r = await mailRig(undefined, {}, undefined, {
    before: async (rig) => {
      await setThreadOwner(rig.store, {
        connection: 'channel.gmail',
        thread: 'thread1',
        owner: 'other_tool',
        by: 'operator',
      });
    },
  });
  onTestFinished(() => r.close());
  expect(r.ofType('channel.note').map((e) => e.data)).toEqual([{ note: 'observed', why: 'other_tool' }]);
  expect(r.model.requests).toHaveLength(0);
  expect(r.fake.writes).toEqual([]);
});
