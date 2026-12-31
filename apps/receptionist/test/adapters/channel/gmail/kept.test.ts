// s46-approve (PANT-4340, D180): a mail draft the check stopped is not in the mailbox, where it could be sent by hand
// past the check. It waits in Cardea, can be edited and dropped there, and a yes sends it, or writes it where the
// connection only drafts. A draft that is in the mailbox when something later goes out is taken back while nobody
// changed it.
import { expect, it, onTestFinished, vi } from 'vitest';
import type { Autonomy } from '../../../../src/channels/autonomy.js';
import { contactIdFor } from '../../../../src/knowledge/contact-id.js';
import { recordHeard, recordLeft } from '../../../../src/outgoing/record.js';
import { createRepliesService } from '../../../../src/replies/service.js';
import { mailRig } from './rig.js';

const SLACK = { channelId: 'channel.slack', threadId: 'D1' };

/** The guest’s mail is in; `stopped`: something of ours goes out to them while the answer is written. */
async function rig(mode: Autonomy, stopped = true, configure?: Parameters<typeof mailRig>[0]) {
  const told: string[] = [];
  const asked: string[] = [];
  let left: (ref: string) => Promise<unknown> = async () => {};
  const r = await mailRig(configure, {}, undefined, {
    ownSalt: true,
    autonomy: () => mode,
    tell: (text) => void told.push(text),
    async outbound({ text }) {
      asked.push(text);
      return true;
    },
    async before({ store, time }) {
      const salt = store.contactSalt ?? '';
      const contactId = contactIdFor(salt, 'email', 'guest@example.com');
      left = (ref) => {
        time.elapse(1_000);
        const at = new Date(time.clock.now()).toISOString();
        return recordLeft(store, salt, { ...SLACK, contactId, purpose: 'reply', ref, at });
      };
    },
    answer: async () => {
      if (stopped) await left('out-1');
      return { say: 'That works.', action: null };
    },
  });
  onTestFinished(() => r.close());
  expect(r.errors).toEqual([]);
  const replies = createRepliesService({
    clock: r.time.clock,
    async deliver() {
      throw new Error('Unexpected delivery');
    },
    mailConnections: async () => ({
      channels: [{ id: 'channel.gmail', audience: 'guests', autonomy: mode }],
      responding: true,
    }),
    sendHeld: (_slug, reply, how) => r.channel.sendHeld(reply.id, how),
    writeHeld: (_slug, reply, how) => r.channel.writeHeld(reply.id, how),
  });
  const [first] = await r.replies();
  const id = first?.id ?? '';
  return {
    ...r,
    told,
    asked,
    id,
    left,
    heard: (ref: string) => {
      r.time.elapse(1_000);
      const at = new Date(r.time.clock.now()).toISOString();
      const contactId = contactIdFor(r.salt, 'email', 'guest@example.com');
      return recordHeard(r.store, r.salt, { ...SLACK, contactId, ref, at });
    },
    held: async () => (await r.replies()).find((one) => one.id === id),
    show: (of = id) => replies.show(r.home, r.slug, of),
    edit: (text: string) => replies.edit(r.home, r.slug, id, text),
    drop: () => replies.drop(r.home, r.slug, id),
    approve: (seen?: string) => replies.approve(r.home, r.slug, id, undefined, seen === undefined ? {} : { seen }),
  };
}

const plain = (raw = '') => Buffer.from(raw.split('\r\n\r\n')[1] ?? '', 'base64').toString();

it('is not in the mailbox, can be edited here, and a yes that names what is out sends it in its thread', async () => {
  const r = await rig('approve_before_send');
  expect(r.fake.writes).toEqual([]);
  expect(r.told).toEqual([expect.stringMatching(/waits for you in Cardea\..*our message out-1 on channel\.slack/)]);
  expect(await r.show()).toMatchObject({
    reply: { state: 'held', keptMail: { to: 'guest@example.com', subject: 'Question' } },
    out: [{ ref: 'out-1', channelId: 'channel.slack' }],
    unread: [expect.stringContaining('Other mail with this person was not read')],
    yes: 'sends',
  });
  expect(await r.edit('This works.')).toMatchObject({ ok: true });
  // A yes that has not seen it does not send it.
  expect(await r.approve()).toMatchObject({ ok: false, reason: expect.stringContaining('has no answer yet') });
  expect(r.fake.posted).toEqual([]);
  expect(await r.approve((await r.show())?.seen)).toMatchObject({ ok: true, reply: { state: 'sent' } });
  expect(r.fake.posted).toHaveLength(1);
  const [sent] = r.fake.posted;
  expect(sent?.threadId).toBe('thread1');
  expect(sent?.raw).toContain('In-Reply-To: <m1@example.com>');
  expect(plain(sent?.raw)).toContain('This works.');
  expect(r.asked.at(-1)).toContain('This works.');
  expect(r.fake.drafts).toEqual([]);
  // Who it was for is not kept once it is gone.
  expect(await r.held()).toMatchObject({ state: 'sent', keptMail: null });
});

it('can be dropped here, and the next look at the mailbox leaves it dropped', async () => {
  const r = await rig('approve_before_send');
  expect(await r.drop()).toMatchObject({ ok: true });
  await r.advance();
  expect(r.errors).toEqual([]);
  expect(await r.held()).toMatchObject({ state: 'dropped', keptMail: null });
  expect(r.fake.writes).toEqual([]);
});

it('on a connection that only drafts a yes writes it into the mailbox and says that it was not sent', async () => {
  const r = await rig('draft_only');
  const shown = await r.show();
  expect(shown?.yes).toBe('writes');
  expect(await r.approve()).toMatchObject({ ok: false });
  expect(r.fake.writes).toEqual([]);
  expect(await r.approve(shown?.seen)).toMatchObject({
    ok: true,
    reply: { state: 'held', stopReason: expect.stringMatching(/Written into your mailbox as a draft.*by hand/) },
  });
  expect(r.fake.writes).toEqual(['drafts']);
  expect(r.fake.drafts[0]?.raw).toContain('In-Reply-To: <m1@example.com>');
  // It was put there with a yes for what is out: the next look does not take it back.
  await r.advance();
  expect(r.errors).toEqual([]);
  expect(r.fake.writes).toEqual(['drafts']);
  // Something else going out later is not covered by that yes.
  await r.left('out-2');
  await r.advance();
  expect(r.fake.writes).toEqual(['drafts', 'delete drafts/d1']);
  expect(await r.held()).toMatchObject({ state: 'held', keptMail: { to: 'guest@example.com' } });
});

it('a new mail in the thread that was not read yet stops the yes', async () => {
  const r = await rig('approve_before_send');
  const seen = (await r.show())?.seen;
  const later = structuredClone(r.fake.messages[0]);
  if (later === undefined) throw new Error('no mail');
  r.fake.messages.push({ ...later, id: 'm2' });
  expect(await r.approve(seen)).toMatchObject({ ok: false, reason: expect.stringContaining('not read yet') });
  expect(r.fake.posted).toEqual([]);
});

it('a draft in the mailbox is taken back when something later goes out, and the operator is told', async () => {
  const r = await rig('approve_before_send', false);
  expect(r.fake.writes).toEqual(['drafts']);
  await r.left('out-1');
  await r.advance();
  expect(r.errors).toEqual([]);
  expect(r.fake.writes).toEqual(['drafts', 'delete drafts/d1']);
  expect(r.told).toEqual([expect.stringMatching(/taken out of your mailbox: our message out-1 on channel\.slack/)]);
  expect(await r.held()).toMatchObject({
    state: 'held',
    stopReason: expect.stringMatching(/^Taken out of your mailbox/),
    keptMail: { to: 'guest@example.com', subject: 'Question', parent: '<m1@example.com>' },
  });
  await r.advance();
  expect(r.told).toHaveLength(1);
  // It is still theirs to send.
  expect(await r.approve((await r.show())?.seen)).toMatchObject({ ok: true });
  expect(r.fake.posted).toHaveLength(1);
});

it('a draft that somebody changed stays where it is, and the operator is told once', async () => {
  const r = await rig('approve_before_send', false);
  r.fake.edited = { text: 'My own words.' };
  await r.left('out-1');
  await r.advance();
  await r.advance();
  expect(r.errors).toEqual([]);
  expect(r.fake.writes).toEqual(['drafts']);
  expect(r.told).toEqual([expect.stringMatching(/still in your mailbox, because it was changed there.*out-1/)]);
  expect(await r.held()).toMatchObject({ state: 'held', keptMail: null });
});

it('a draft stays while they have answered what went out', async () => {
  const r = await rig('approve_before_send', false);
  await r.left('out-1');
  await r.heard('m2');
  await r.advance();
  expect(r.fake.writes).toEqual(['drafts']);
  expect(r.told).toEqual([]);
});

it('a first mail that was stopped has no thread until a yes sends it, and is in that thread from then on', async () => {
  const r = await rig('approve_before_send', false, (fake) => {
    fake.messages = [];
  });
  const contactId = contactIdFor(r.salt, 'email', 'guest@example.com');
  await r.left('out-1');
  const mail = { to: 'guest@example.com', subject: 'The proposal', text: 'Hello.', sessionId: 'dsp-1', contactId };
  const made = await r.channel.compose(mail);
  expect(made.thread).toBe('');
  expect(r.fake.writes).toEqual([]);
  await expect(r.channel.sendHeld(made.held)).rejects.toThrow(/has no answer yet/);
  const seen = (await r.show(made.held))?.seen ?? '';
  await r.channel.sendHeld(made.held, { seen });
  expect(r.fake.posted).toEqual([{ raw: expect.stringContaining('Subject: The proposal'), threadId: undefined }]);
  expect((await r.replies()).find((one) => one.id === made.held)?.threadId).toBe('tnew1');
});

it('a draft that cannot be taken back is told once, tried again, and never forgotten when its reply goes out', async () => {
  const r = await rig('approve_before_send', false);
  r.fake.failDelete = true;
  await r.left('out-1');
  await r.advance();
  await r.advance();
  expect(r.errors).toEqual([]);
  expect(r.told).toEqual([expect.stringMatching(/could not be taken out of your mailbox yet.*Do not send it there/)]);
  // The copy in Cardea is what goes out; the old draft could still be sent there by hand.
  expect(await r.approve((await r.show())?.seen)).toMatchObject({ ok: true });
  expect(r.fake.posted).toHaveLength(1);
  expect(r.told).toHaveLength(2);
  expect(r.told[1]).toMatch(/An older draft .* could not be deleted from your mailbox.*do not send it there/);
  await r.advance();
  expect(r.told).toHaveLength(2);
  expect(r.fake.exists).toBe(true);
  r.fake.failDelete = false;
  await r.advance();
  expect(r.fake.writes.at(-1)).toBe('delete drafts/d1');
  expect(r.fake.exists).toBe(false);
  const { length } = r.fake.writes;
  await r.advance();
  expect(r.fake.writes).toHaveLength(length);
  expect(r.errors).toEqual([]);
});

it('one dropped in Cardea while it could not be taken back is taken out all the same', async () => {
  const r = await rig('approve_before_send', false);
  r.fake.failDelete = true;
  await r.left('out-1');
  await r.advance();
  expect(await r.drop()).toMatchObject({ ok: true });
  r.fake.failDelete = false;
  await r.advance();
  expect(r.fake.exists).toBe(false);
  expect(r.fake.posted).toEqual([]);
});

/** The mailbox makes the draft and Cardea never hears of it. */
async function lost() {
  const r = await rig('draft_only');
  const seen = (await r.show())?.seen;
  r.fake.loseAnswer = true;
  expect(await r.approve(seen)).toMatchObject({ ok: false });
  r.fake.loseAnswer = false;
  expect(r.fake.writes).toEqual(['drafts']);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
  onTestFinished(() => clock.mockRestore());
  return { ...r, seen };
}

it('a stop after the mailbox made the draft leads to no second one at the next yes', async () => {
  const r = await lost();
  expect(await r.approve(r.seen)).toMatchObject({ ok: true });
  expect(r.fake.writes).toEqual(['drafts']);
  expect(await r.held()).toMatchObject({ state: 'held', keptMail: null });
});

it('and the next look at the mailbox finds it without a yes', async () => {
  const r = await lost();
  await r.advance();
  expect(r.errors).toEqual([]);
  expect(await r.held()).toMatchObject({
    keptMail: null,
    stopReason: expect.stringMatching(/Written into your mailbox/),
  });
  expect(r.fake.writes).toEqual(['drafts']);
});

it.each([
  ['at the next yes', false],
  ['at the next look', true],
])(
  'one the operator changed before Cardea found it, noticed %s, is told of once the second is written',
  async (_, look) => {
    const r = await lost();
    r.fake.edited = { text: 'My own words.' };
    if (look) await r.advance();
    const about = () => r.told.filter((text) => /another draft to the same person/.test(text));
    expect(about()).toEqual([]);
    expect(await r.approve(r.seen)).toMatchObject({ ok: true });
    expect(r.fake.writes).toEqual(['drafts', 'drafts']);
    expect(about()).toHaveLength(1);
    await r.advance();
    expect(about()).toHaveLength(1);
  },
);

it('a draft changed in the mailbox to name a day leaves on a yes, and the operator is told that no calendar was asked', async () => {
  const r = await rig('approve_before_send', false);
  // The day is far ahead of the clock of this rig and fits its weekday.
  r.fake.edited = { text: 'See you Tuesday 6 January 2026 at 2 PM.' };
  expect(await r.approve((await r.show())?.seen)).toMatchObject({ ok: true });
  expect(r.fake.sent).toHaveLength(1);
  expect(r.told).toEqual([
    expect.stringMatching(/^The mail you changed in your mailbox.*has left\..*none is connected/),
  ]);
});

it.each([
  ['that cannot be read', 'text/html', /could not read/],
  ['that was not read yet', 'text/plain', /not read yet/],
])('a yes sends nothing on top of a new mail %s', async (_, mimeType, reason) => {
  const r = await rig('approve_before_send');
  const seen = (await r.show())?.seen;
  const first = r.fake.messages[0];
  if (first === undefined) throw new Error('no mail');
  const headers = [...(first.payload.headers ?? []).slice(0, 2), { name: 'Message-ID', value: '<m2@example.com>' }];
  const body = { data: Buffer.from('<img>').toString('base64url') };
  r.fake.messages.push({ ...first, id: 'm2', payload: { mimeType, headers, body } });
  expect(await r.approve(seen)).toMatchObject({ ok: false, reason: expect.stringMatching(reason) });
  expect(r.fake.posted).toEqual([]);
});
