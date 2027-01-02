// s46-gate (PANT-4339): the one check in front of every message to an outside person. Real files of a real install,
// two receptionists; the "service" is a function that spends the permit as an adapter does.

import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BookingError } from '../../src/contracts/booking.js';
import { SendUnknownError, StoppedError } from '../../src/contracts/outgoing.js';
import { NotSentError } from '../../src/contracts/send-approvals.js';
import { calendarWrite } from '../../src/outgoing/calendar.js';
import { ANSWER_WAIT_MS, createGate, type GateDeps } from '../../src/outgoing/gate.js';
import type { Outgoing } from '../../src/outgoing/message.js';
import { calendarText, handOver } from '../../src/outgoing/permit.js';
import { addressIds, recordHeard, recordOf } from '../../src/outgoing/record.js';
import { recoverSends, settleSend, unknownSends } from '../../src/outgoing/settle.js';
import { readShown } from '../../src/replies/shown.js';
import { claimHeldReplyForSend, getHeldReply, holdReply, settleFailedSend } from '../../src/replies/store.js';
import { ensureContactSalt } from '../../src/store/contact-salt.js';
import { openReceptionistFile, type ReceptionistStore } from '../../src/store/receptionist-store.js';
import type { Slug } from '../../src/store/slug.js';
import { openStoreForReading } from '../../src/store/sqlite.js';
import { INSTANCE_DB, REGISTRY_APPLICATION_ID } from '../../src/store/system-store.js';
import { context, homeWith, invoke } from '../calls-store/fixtures.js';
import { onCleanup, receptionistDbPath } from '../store/fixtures.js';

const MAIL = 'riley@example.com';
const START = Date.parse('2026-03-02T10:00:00.000Z'); // a Monday

/** A message with whatever a test says of it; what the types would refuse is among it on purpose. */
type Loose = {
  [K in 'purpose' | 'channelId' | 'thread' | 'text' | 'to']?: Outgoing[K];
} & {
  answers?: { ref: string; part?: string };
  replyId?: string;
  seen?: string;
  seenAt?: string | undefined;
  automatic?: boolean;
  sessionId?: string;
  words?: string;
};

async function rig() {
  const f = await homeWith(['studio', 'sales']);
  const store = await f.stores.get(f.slugs.studio as Slug);
  const other = await f.stores.get(f.slugs.sales as Slug);
  const salt = await ensureContactSalt(store);
  const time = { now: START };
  const told: string[] = [];
  /** What reached the outside, in order. */
  const left: string[] = [];
  const gate = (of: ReceptionistStore = store, more: Partial<GateDeps> = {}) =>
    createGate(of, { salt, now: () => time.now, wait: async () => {}, tell: (text) => void told.push(text), ...more });
  const message = (more: Loose = {}): Outgoing =>
    ({
      purpose: 'reply',
      channelId: 'channel.slack',
      thread: 'D1',
      text: 'That works.',
      to: { emails: [MAIL] },
      ...(more.replyId === undefined ? { seenAt: new Date(time.now).toISOString() } : {}),
      ...more,
    }) as Outgoing;
  const posting =
    (of: Outgoing, then: () => void | Promise<void> = () => {}) =>
    async (permit: Parameters<typeof handOver>[0]) => {
      await handOver(permit, { thread: of.thread, text: of.text, recipients: of.to.emails ?? of.to.phones ?? [] });
      left.push(of.text);
      await then();
    };
  const send = (more: Loose = {}, on = gate(), then?: () => void | Promise<void>) => {
    const of = message(more);
    return on.send(of, posting(of, then));
  };
  const [id = ''] = addressIds(salt, { email: MAIL });
  const heard = async (ref: string, thread = 'D1', on: ReceptionistStore = store) => {
    time.now += 60_000;
    await recordHeard(on, salt, {
      contactId: id,
      channelId: 'channel.slack',
      threadId: thread,
      ref,
      at: new Date(time.now).toISOString(),
    });
    time.now += 60_000;
  };
  return { ...f, store, other, salt, time, told, left, gate, message, posting, send, id, heard };
}

const why = (work: Promise<unknown>) =>
  work.then(
    () => 'it left',
    (error: Error) => error.message,
  );

describe('our last message has no answer', () => {
  it.each(['reply', 'first', 'follow_up', 'call'] as const)(
    'stops a %s, on this and on another channel',
    async (purpose) => {
      const r = await rig();
      await r.send({ purpose: 'first' });
      r.time.now += 86_400_000;
      for (const channelId of ['channel.slack', 'channel.gmail']) {
        const work = r.send({ purpose, channelId, text: 'Did you see this?' });
        await expect(work).rejects.toBeInstanceOf(StoppedError);
        // It names the message, its channel and its day.
        expect(await why(work)).toMatch(/our message snd_\S+ on channel\.slack of Monday 2 March has no answer yet/);
      }
      expect(r.left).toEqual(['That works.']);
      await r.heard('m1');
      await r.send({ purpose, text: 'Thank you.' });
      expect(r.left).toEqual(['That works.', 'Thank you.']);
    },
  );

  it('says of another assistant only that it wrote, on which channel and when', async () => {
    const r = await rig();
    await r.send({ purpose: 'first' }, r.gate(r.other));
    const reason = await why(r.send());
    expect(reason).toMatch(/another of your assistants wrote to this person on channel\.slack on Monday 2 March/);
    expect(reason).not.toMatch(/snd_|sales/);
  });

  it('nothing goes out by itself to somebody with mail nobody read', async () => {
    const r = await rig();
    await r.heard('m1');
    expect(await why(r.send({ automatic: true }))).toMatch(/^Not sent by itself/);
    expect(r.left).toEqual([]);
  });

  it('the operator typing it themselves is never stopped, and is on record', async () => {
    const r = await rig();
    await r.send();
    await r.send({ purpose: 'operator', text: 'It is me.' });
    expect(r.left).toEqual(['That works.', 'It is me.']);
    expect(await why(r.send())).toMatch(/has no answer yet/);
  });

  it('what cannot be read stops it, and says which', async () => {
    const r = await rig();
    await r.heard('m1');
    await r.stores.closeAll();
    const path = receptionistDbPath(r.home, 'sales');
    for (const end of ['', '-wal', '-shm']) rmSync(path + end, { force: true });
    writeFileSync(path, 'not a database');
    const file = await openReceptionistFile(r.home, r.slugs.studio as Slug);
    onCleanup(() => file.close());
    expect(await why(r.send({}, r.gate(file.store)))).toMatch(/^Not sent: the record of sales could not be read/);
    expect(r.left).toEqual([]);
  });
});

describe('a receptionist that is blocked', () => {
  it.each([
    ['open_failed', /^Not sent: the record of sales could not be read/],
    // Its file is readable, and it may have written to this person.
    ['moved_away', /another of your assistants wrote to this person/],
    // Its setup never ended: it has spoken to nobody.
    ['setup_incomplete', /^it left$/],
  ])('%s', async (lastError, expected) => {
    const r = await rig();
    if (lastError === 'moved_away') await r.send({ purpose: 'first' }, r.gate(r.other));
    await r.registry.setReceptionistState(r.other.receptionistId, 'blocked', lastError);
    expect(await why(r.send())).toMatch(expected);
  });

  it('stops no live answer and not the operator’s own typing: they need the receptionist’s own file only', async () => {
    const r = await rig();
    await r.heard('m1');
    await r.registry.setReceptionistState(r.other.receptionistId, 'blocked', 'open_failed');
    await r.stores.close(r.other.slug);
    writeFileSync(receptionistDbPath(r.home, 'sales'), 'not a database');
    await r.send({ purpose: 'answer', answers: { ref: 'm1' } });
    await r.send({ purpose: 'operator', text: 'It is me.' });
    expect(r.left).toEqual(['That works.', 'It is me.']);
    expect(await why(r.send())).toMatch(/^Not sent: the record of sales could not be read/);
  });
});

describe('two sends at the same moment', () => {
  it.each(['one receptionist', 'two receptionists'])('one leaves and the other is held: %s', async (who) => {
    const r = await rig();
    await r.heard('m1');
    const second = r.gate(who === 'one receptionist' ? r.store : r.other);
    const both = await Promise.allSettled([r.send({ text: 'A' }), r.send({ text: 'B' }, second)]);
    expect(both.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
    const lost = both.find((one) => one.status === 'rejected');
    expect(lost?.status === 'rejected' && lost.reason).toBeInstanceOf(StoppedError);
    expect(r.left).toHaveLength(1);
  });

  it('a live answer waits for the other, up to 20 seconds, and then is held', async () => {
    const r = await rig();
    await r.heard('m1');
    let release = () => {};
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started = () => {};
    const inHand = new Promise<void>((resolve) => {
      started = resolve;
    });
    const first = r.send({ text: 'A' }, r.gate(), () => {
      started();
      return slow;
    });
    await inHand;
    const answer: Loose = { purpose: 'answer', text: 'B', answers: { ref: 'm1' } };
    let waited = 0;
    const held = r.send(
      answer,
      r.gate(r.store, {
        wait: async (ms) => {
          waited += ms;
        },
      }),
    );
    expect(await why(held)).toMatch(/another message to this person is being sent at this moment/);
    expect(waited).toBe(ANSWER_WAIT_MS);

    let looks = 0;
    const wait = async () => {
      if (++looks === 3) {
        release();
        await first;
      }
    };
    await r.send(answer, r.gate(r.store, { wait }));
    expect(r.left).toEqual(['A', 'B']);
  });

  it('a late answer between the approval and the send stops it', async () => {
    const r = await rig();
    await r.heard('m1');
    const seenAt = new Date(r.time.now).toISOString();
    await r.heard('m2');
    expect(await why(r.send({ seenAt }))).toMatch(/a new message came in from this person/);
    // And one that comes after the first look, just before the service is called.
    const of = r.message();
    const work = r.gate().send(of, async (permit) => {
      await r.heard('m3', 'D1');
      await r.posting(of)(permit);
    });
    expect(await why(work)).toMatch(/a new message came in from this person/);
    expect(r.left).toEqual([]);
    await r.send();
    expect(r.left).toHaveLength(1);
  });
});

it('what another assistant heard after the reply was written stops it too', async () => {
  const r = await rig();
  await r.heard('m1');
  const { id } = await sending(r, () => {});
  await r.heard('m2', 'D1', r.other);
  expect(await why(r.send({ replyId: id }))).toMatch(/a new message came in from this person on channel\.slack/);
  await r.send({ replyId: id, seen: await yes(r, id) });
  expect(r.left).toEqual(['That works.']);
});

describe('one message heard', () => {
  it('is not taken for the one another assistant heard under the same thread and number', async () => {
    const r = await rig();
    // A platform counts the messages of each bot by itself, so two of them share a number.
    for (const on of [r.store, r.other]) {
      await r.heard('7', 'D1', on);
      await r.send({ purpose: 'answer', answers: { ref: '7' } }, r.gate(on));
    }
    expect(r.left).toHaveLength(2);
  });

  it('gets its reply, the fixed lines and the closing line, each once; a further one waits', async () => {
    const r = await rig();
    await r.heard('m1');
    const post = async (name: string | undefined, text: string) => {
      const of = r.message({
        purpose: 'answer',
        text,
        to: { contactIds: [r.id] },
        answers: { ref: 'm1', ...(name === undefined ? {} : { part: name }) },
      });
      await r.gate().send(of, async (permit) => {
        await handOver(permit, { thread: of.thread, text });
        r.left.push(text);
      });
    };
    await post('files', 'I cannot open files.');
    await post(undefined, 'We are open from nine.');
    await post('closing', 'Goodbye.');
    expect(r.left).toEqual(['I cannot open files.', 'We are open from nine.', 'Goodbye.']);
    expect(await why(post(undefined, 'We are open from nine.'))).toMatch(/this answer went out already/);
    expect(await why(r.send({ text: 'One more thing.' }))).toMatch(/has no answer yet/);
    // An answer to a message nobody heard is no answer.
    const unheard = r.send({ purpose: 'answer', answers: { ref: 'm9' } });
    expect(await why(unheard)).toMatch(/the message this answers could not be read/);
    expect(r.left).toHaveLength(3);
  });
});

/** A held reply being sent, as the replies do it. */
/** The mark of what is shown with this reply now. */
async function yes(r: Awaited<ReturnType<typeof rig>>, id: string): Promise<string> {
  const reply = await getHeldReply(r.store, id);
  return (reply && (await readShown(r.store, reply, { now: r.time.now })).seen) ?? '';
}

async function sending(r: Awaited<ReturnType<typeof rig>>, then: () => void) {
  const held = await holdReply(r.store, {
    sessionId: 's1',
    channelId: 'channel.slack',
    threadId: 'D1',
    contactId: r.id,
    draftText: 'That works.',
    mailTo: MAIL,
    expireDays: 7,
    now: new Date(r.time.now),
  });
  if (!held.ok) throw new Error(held.reason);
  const { id } = held.reply;
  await claimHeldReplyForSend(r.store, id);
  const seen = await yes(r, id);
  const work = () => r.send({ replyId: id, seen }, r.gate(), then);
  return { id, work };
}

describe('nobody can say whether it went out', () => {
  const timeout = () => {
    throw new Error('socket hang up');
  };

  it('counts as sent, is not sent again, and the operator can say either', async () => {
    const r = await rig();
    await r.heard('m1');
    const { id, work } = await sending(r, timeout);
    const error = await work().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SendUnknownError);
    await settleFailedSend(r.store, id, error);
    expect(r.told).toHaveLength(1);
    expect(r.told[0]).toMatch(/It is not known whether .* went out\..*cardea outgoing settle/);
    expect(r.told[0]).not.toContain('Tuesday works');
    expect(await getHeldReply(r.store, id)).toMatchObject({ state: 'sent', sendUnknown: true });
    expect(await claimHeldReplyForSend(r.store, id)).toMatchObject({ ok: false });
    expect(await why(r.send({ text: 'Again' }))).toMatch(new RegExp(`our message ${id} .*has no answer yet`));

    const [send] = await unknownSends(r.store);
    expect(send).toMatchObject({ messageRef: id, channelId: 'channel.slack' });
    // It did not: the reply waits again, and nothing is out any more.
    await settleSend(r.store, send?.sendId ?? '', false, r.time.now);
    expect(await getHeldReply(r.store, id)).toMatchObject({
      state: 'held',
      sentText: null,
      sendUnknown: false,
      stopReason: expect.stringContaining('did not go out'),
    });
    expect(await unknownSends(r.store)).toEqual([]);
    await claimHeldReplyForSend(r.store, id);
    await r.send({ replyId: id, seen: await yes(r, id) });
    expect(r.left).toEqual(['That works.', 'That works.']);
  });

  it('it did go out: it stays sent and still waits for an answer', async () => {
    const r = await rig();
    await r.heard('m1');
    const { id, work } = await sending(r, timeout);
    await settleFailedSend(r.store, id, await work().catch((e: unknown) => e));
    const [send] = await unknownSends(r.store);
    expect(await settleSend(r.store, send?.sendId ?? '', true)).toBeDefined();
    expect(await settleSend(r.store, send?.sendId ?? '', true)).toBeUndefined();
    expect(await getHeldReply(r.store, id)).toMatchObject({ state: 'sent', sendUnknown: false });
    expect(await why(r.send({ text: 'Again' }))).toMatch(/has no answer yet/);
  });

  it('a refusal of the service is no unknown: nothing left, and it may be tried again', async () => {
    const r = await rig();
    await r.heard('m1');
    const refuse = () => {
      throw new NotSentError('The platform refused it.');
    };
    await expect(r.send({}, r.gate(), refuse)).rejects.toThrow('The platform refused it.');
    expect(await unknownSends(r.store)).toEqual([]);
    await r.send();
    expect(await recordOf(r.store, [r.id])).toHaveLength(2);
  });

  it.each([
    ['before the service was called', false],
    ['after the service was called', true],
  ])('a crash %s', async (_when, handed) => {
    const r = await rig();
    await r.heard('m1');
    const { id } = await sending(r, () => {});
    const { outgoing } = r.registry;
    const people = [r.id];
    await outgoing.claim(
      {
        sendId: 'snd_crash',
        receptionistId: r.store.receptionistId,
        channelId: 'channel.slack',
        purpose: 'reply',
        messageRef: id,
        people,
        maybe: people,
        alone: true,
      },
      r.time.now,
    );
    if (handed) await outgoing.hand('snd_crash', r.time.now);
    // The process is gone here; this is the next start.
    const warned: unknown[] = [];
    await recoverSends(
      r.home,
      outgoing,
      [r.slugs.studio as Slug],
      () => r.time.now,
      (_slug, e) => void warned.push(e),
    );
    expect(warned).toEqual([]);
    const reply = await getHeldReply(r.store, id);
    if (handed) {
      expect(reply).toMatchObject({ state: 'sent', sendUnknown: true });
      expect(await why(r.send())).toMatch(/has no answer yet/);
      await settleSend(r.store, 'snd_crash', false);
      expect((await getHeldReply(r.store, id))?.state).toBe('held');
    } else
      expect(reply).toMatchObject({ state: 'held', stopReason: expect.stringMatching(/^Not sent: Cardea stopped/) });
    await r.send();
    expect(r.left).toHaveLength(1);
  });

  it('an answer that hung in the air when it crashed is on record once the operator says it left', async () => {
    const r = await rig();
    await r.heard('m1');
    const send = { receptionistId: r.store.receptionistId, channelId: 'channel.slack', people: [r.id], maybe: [r.id] };
    const { outgoing } = r.registry;
    await outgoing.claim({ ...send, sendId: 'snd_x', messageRef: 'snd_x', purpose: 'reply', alone: true }, r.time.now);
    await outgoing.hand('snd_x', r.time.now);
    await outgoing.recover(r.time.now);
    await settleSend(r.store, 'snd_x', true);
    expect((await recordOf(r.store, [r.id])).at(-1)).toMatchObject({ direction: 'left', ref: 'snd_x' });
  });

  it('a claim that was held too long is not handed over', async () => {
    const r = await rig();
    await r.heard('m1');
    const of = r.message();
    const work = r.gate().send(of, async (permit) => {
      r.time.now += 61_000;
      await r.posting(of)(permit);
    });
    expect(await why(work)).toMatch(/took too long/);
    expect(r.left).toEqual([]);
  });
});

describe('a stop while a reply approved in Human Review is sent', () => {
  const restart = (r: Awaited<ReturnType<typeof rig>>) =>
    recoverSends(
      r.home,
      r.registry.outgoing,
      [r.slugs.studio as Slug],
      () => r.time.now,
      (_slug, error) => {
        throw error;
      },
    );
  const used = (r: Awaited<ReturnType<typeof rig>>, id: string, more = '') =>
    r.store.run(`update held_replies set review_state = 'used', review_request_id = 'req-1'${more} where id = ?`, [id]);
  const claimed = async (r: Awaited<ReturnType<typeof rig>>, id: string, handed: boolean) => {
    const people = [r.id];
    const send = { sendId: 'snd_crash', receptionistId: r.store.receptionistId, channelId: 'channel.slack' };
    await r.registry.outgoing.claim(
      { ...send, purpose: 'reply', messageRef: id, people, maybe: people, alone: true },
      r.time.now,
    );
    if (handed) await r.registry.outgoing.hand('snd_crash', r.time.now);
  };

  it.each(['no', 'yes'] as const)('handed over: the operator says %s', async (left) => {
    const r = await rig();
    await r.heard('m1');
    const { id } = await sending(r, () => {});
    await used(r, id);
    await claimed(r, id, true);
    await restart(r);
    expect(await getHeldReply(r.store, id)).toMatchObject({
      state: 'sent',
      sendUnknown: true,
      reviewState: 'done',
      reviewOutcome: 'unknown',
    });
    expect(await unknownSends(r.store)).toHaveLength(1);
    await settleSend(r.store, 'snd_crash', left === 'yes', r.time.now);
    expect(await getHeldReply(r.store, id)).toMatchObject(
      left === 'yes'
        ? { state: 'sent', sendUnknown: false, reviewOutcome: 'sent' }
        : { state: 'held', reviewState: null, reviewOutcome: null },
    );
  });

  it('not handed over: it waits again and is asked for anew', async () => {
    const r = await rig();
    await r.heard('m1');
    const { id } = await sending(r, () => {});
    await used(r, id);
    await claimed(r, id, false);
    await restart(r);
    expect(await getHeldReply(r.store, id)).toMatchObject({
      state: 'held',
      reviewState: null,
      stopReason: expect.stringMatching(/^Not sent: Cardea stopped/),
    });
    expect(await claimHeldReplyForSend(r.store, id)).toMatchObject({ ok: true });
  });

  it('stopped between the approval and the claim: it waits again', async () => {
    const r = await rig();
    await r.heard('m1');
    const { id } = await sending(r, () => {});
    await used(r, id, ", state = 'held'");
    await restart(r);
    expect(await getHeldReply(r.store, id)).toMatchObject({ state: 'held', reviewState: null });
  });

  it.each(['yes', 'no'] as const)('one stuck since before this version may have gone out: %s', async (left) => {
    const r = await rig();
    await r.heard('m1');
    const { id } = await sending(r, () => {});
    await used(r, id, ', record_seq = null');
    await restart(r);
    const [send] = await unknownSends(r.store);
    expect(send).toMatchObject({ messageRef: id, state: 'unknown' });
    expect(await why(r.send({ text: 'Again' }))).toMatch(/has no answer yet/);
    await restart(r);
    expect(await unknownSends(r.store)).toHaveLength(1);
    await settleSend(r.store, send?.sendId ?? '', left === 'yes', r.time.now);
    expect((await getHeldReply(r.store, id))?.state).toBe(left === 'yes' ? 'sent' : 'held');
  });
});

describe('the calendar', () => {
  it('books, moves and cancels whatever is open, on record, and is no message without an answer', async () => {
    const r = await rig();
    await r.heard('m1');
    await r.send();
    for (const act of ['book', 'move', 'cancel'] as const)
      await calendarWrite(r.store, act, { id: 1 }, { emails: [MAIL] }, async (permit) => {
        await handOver(permit, { thread: '', text: calendarText(act, { id: 1 }) });
        r.left.push(act);
      });
    expect(r.left).toEqual(['That works.', 'book', 'move', 'cancel']);
    expect((await recordOf(r.store, [r.id])).filter((row) => row.kind === 'calendar')).toHaveLength(3);
    await r.heard('m2');
    await calendarWrite(r.store, 'book', {}, { emails: [MAIL] }, async () => {});
    await r.send({ text: 'It is booked.' });
    expect(r.left.at(-1)).toBe('It is booked.');
  });

  it('is on record when the booking may stand, and not when it was refused', async () => {
    const r = await rig();
    const book = (error: Error) =>
      calendarWrite(r.store, 'book', {}, { emails: [MAIL] }, async (permit) => {
        await handOver(permit, { thread: '', text: calendarText('book', {}) });
        throw error;
      }).catch(() => {});
    await book(new BookingError('slot_taken'));
    expect(await recordOf(r.store, [r.id])).toEqual([]);
    await book(new Error('socket hang up'));
    expect(await recordOf(r.store, [r.id])).toHaveLength(1);
  });
});

it('the list of the install holds ids, channel and time, never words, a title or a name (D58)', async () => {
  const r = await rig();
  await r.heard('m1');
  await r.send({ words: 'That works.' });
  const db = await openStoreForReading(join(r.home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  onCleanup(() => db.close());
  const rows = JSON.stringify([
    await db.all('select * from outgoing_sends'),
    await db.all('select * from outgoing_send_people'),
  ]);
  expect(rows).toContain('channel.slack');
  for (const word of ['Tuesday', MAIL, 'riley', 'D1', 'm1']) expect(rows).not.toContain(word);
});

it('is listed and settled by a command, and an erased person is gone from it', async () => {
  const r = await rig();
  await r.heard('m1');
  await r
    .send({}, r.gate(), () => {
      throw new Error('socket hang up');
    })
    .catch(() => {});
  const ctx = context(r);
  const listed = (await invoke(ctx, 'outgoing.list', { slug: 'studio' })) as { sends: { id: string }[] };
  expect(listed.sends).toEqual([expect.objectContaining({ channel_id: 'channel.slack', purpose: 'reply' })]);
  const id = listed.sends[0]?.id ?? '';
  expect(await invoke(ctx, 'outgoing.settle', { slug: 'studio', id, left: 'no' })).toMatchObject({ left: 'no' });
  await expect(invoke(ctx, 'outgoing.settle', { slug: 'studio', id, left: 'no' })).rejects.toThrow(
    /no message .* whose end is unknown/,
  );
  await r.send();
  await r.registry.outgoing.forget([r.id]);
  expect(await r.registry.outgoing.leftTo([r.id])).toEqual([]);
});

it('erasing one person keeps a mail to several for the others', async () => {
  const r = await rig();
  const both = { emails: [MAIL, 'quinn@example.com'] };
  await r.send({ purpose: 'first', to: both });
  const quinn = addressIds(r.salt, { email: 'quinn@example.com' });
  await r.registry.outgoing.forget([...addressIds(r.salt, { email: MAIL })]);
  expect(await r.registry.outgoing.leftTo([r.id])).toEqual([]);
  expect(await r.registry.outgoing.leftTo(quinn)).toHaveLength(1);
  await r.registry.outgoing.forget(quinn);
  const db = await openStoreForReading(join(r.home, INSTANCE_DB), { applicationId: REGISTRY_APPLICATION_ID });
  onCleanup(() => db.close());
  expect(await db.all('select * from outgoing_sends')).toEqual([]);
});

describe('PANT-4920: the shared contact check in front of a first message', () => {
  const checker = (state: 'free' | 'hold' | 'taken', until: string | null = null) => {
    const asked: unknown[] = [];
    return {
      asked,
      deps: {
        contactCheck: async () => ({
          check: async (who: unknown) => {
            asked.push(who);
            return { state, until };
          },
          hold: async () => 'recorded' as const,
        }),
      } satisfies Partial<GateDeps>,
    };
  };

  it('stops a first message to a person held or taken, and lets a free one go', async () => {
    const r = await rig();
    const taken = checker('taken');
    await expect(why(r.send({ purpose: 'first' }, r.gate(r.store, taken.deps)))).resolves.toMatch(
      /shared contact check/,
    );
    expect(taken.asked).toEqual([{ email: MAIL }]);
    const held = checker('hold', '2026-03-09T09:00:00.000Z');
    await expect(why(r.send({ purpose: 'first' }, r.gate(r.store, held.deps)))).resolves.toMatch(/2026-03-09/);
    expect(r.left).toEqual([]);
    await r.send({ purpose: 'first' }, r.gate(r.store, checker('free').deps));
    expect(r.left).toEqual(['That works.']);
  });

  it('holds a first message when the check is down or cannot be opened; silence is not free', async () => {
    const r = await rig();
    const down = {
      contactCheck: async () => ({
        check: async () => {
          throw new Error('down');
        },
        hold: async () => 'unreachable' as const,
      }),
    } satisfies Partial<GateDeps>;
    const work = r.send({ purpose: 'first' }, r.gate(r.store, down));
    await expect(work).rejects.toBeInstanceOf(StoppedError);
    expect(await why(work)).toMatch(/could not be reached/);
    const unopened = {
      contactCheck: async () => {
        throw new Error('Contact check unavailable');
      },
    } satisfies Partial<GateDeps>;
    expect(await why(r.send({ purpose: 'first' }, r.gate(r.store, unopened)))).toMatch(/could not be reached/);
    expect(r.left).toEqual([]);
  });

  it('asks nothing for a reply in an open conversation, or when no check is chosen', async () => {
    const r = await rig();
    const taken = checker('taken');
    await r.send({ purpose: 'reply' }, r.gate(r.store, taken.deps));
    expect(taken.asked).toEqual([]);
    const none = { contactCheck: async () => undefined } satisfies Partial<GateDeps>;
    await r.heard('m1');
    await r.send({ purpose: 'first', text: 'Hello.' }, r.gate(r.store, none));
    expect(r.left).toEqual(['That works.', 'Hello.']);
  });
});
