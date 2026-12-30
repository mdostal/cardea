// The one check in front of every message to an outside person (s46-gate, D179 to D181). Whatever sends asks here, and
// the channel's sending function works only with the permit it gets:
//
// 1. everybody the message goes to is claimed for this one send, in the whole install;
// 2. the record of every receptionist is read for what is out to them, on any channel;
// 3. ours without an answer stops it, what cannot be read stops it;
// 4. just before the service is called it is all read once more, and the send is noted as handed over. From there on
//    it counts as sent, unless the service surely refused it.
//
// `answer` (the reply to a message just heard) goes once for each part of it. `operator` (they type it themselves) is
// never stopped. Booking, moving and cancelling (`calendar.ts`) is never stopped and is only written down.
// A message to the operator alone is none of this: notices, the daily brief, their own phones do not come here.
import { createHmac } from 'node:crypto';
import { type SendPermit, SendUnknownError, StoppedError } from '../contracts/outgoing.js';
import { NotSentError } from '../contracts/send-approvals.js';
import { newOpaqueId } from '../log/audit.js';
import { type ReceptionistStore, readReceptionistFile } from '../store/receptionist-store.js';
import { type ChannelGate, FIXED_PARTS, idsOf, type Outgoing, type OutgoingGate, surelyNotSent } from './message.js';
import { mintPermit } from './permit.js';
import { type InstallFile, type Person, personOf } from './person.js';
import { type Purpose, RECORD_COLUMNS, type RecordRow, recordLeft, threadKey } from './record.js';
import type { OutgoingSend } from './sends.js';

/** How long the answer in a running conversation waits for another send to the same person. */
export const ANSWER_WAIT_MS = 20_000;
const LOOK_AGAIN_MS = 250;

export const gateOf = (gate: OutgoingGate, channelId: string): ChannelGate => ({
  send: (message, deliver) => gate.send({ ...message, channelId }, deliver),
  draft: (message, write) => gate.draft({ ...message, channelId }, write),
});

export interface GateDeps {
  now?(): number;
  salt?: string;
  /** Waits before it looks again whether the person is free. */
  wait?(ms: number): Promise<void>;
  /** Tells the operator in words of ours, never of the conversation. */
  tell?(text: string): Promise<void> | void;
  warn?(error: unknown, message: string): void;
}

const UNREADABLE = (what: string) =>
  `Not sent: ${what} could not be read, so it is not known what was last said to this person. Nothing goes out until it can be read. Run cardea doctor.`;
const MAIL_UNREAD =
  'Not sent by itself: only this thread was read, not the other mail with this person. Read it and approve it yourself.';
const NEWER = 'Not sent: a new message came in from this person after this was written. Read it first.';
const TAKEN = 'Not sent: another message to this person is being sent at this moment. Try again in a minute.';
const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

interface Known {
  /** Our last one without an answer. */
  readonly open: { ref: string; channelId: string; at: string; other: boolean } | undefined;
  /** When they were last heard, and by whom: another value later means they wrote in between. */
  readonly heard: string;
  readonly heardAt: string | undefined;
}

export function createGate(store: ReceptionistStore, deps: GateDeps = {}): OutgoingGate {
  const now = deps.now ?? Date.now;
  const warn = deps.warn ?? (() => {});
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const salt = () => {
    const known = deps.salt ?? store.contactSalt;
    if (known === undefined) throw new StoppedError(UNREADABLE('this install'));
    return known;
  };
  const install = () => {
    if (store.install === undefined) throw new StoppedError(UNREADABLE('this install'));
    return store.install;
  };

  /** Runs `read` over the file of every receptionist that is ready, all open at once. */
  async function withFiles<T>(read: (files: InstallFile[]) => Promise<T>): Promise<T> {
    const { home } = install();
    const others = (await install().listReceptionists()).filter(
      (row) => row.id !== store.receptionistId && row.state === 'ready',
    );
    const open = async (files: InstallFile[], n: number): Promise<T> => {
      const next = others[n];
      if (next === undefined) return read(files);
      let reached = false;
      try {
        return await readReceptionistFile(home, next.slug, async (db) => {
          // The first read says whether the file can be read at all.
          await db.get('select 1 from message_record limit 1');
          reached = true;
          return open([...files, { receptionistId: next.id, db }], n + 1);
        });
      } catch (error) {
        if (reached) throw error;
        warn(error, 'the record of a receptionist could not be read before sending');
        throw new StoppedError(UNREADABLE(`the record of ${next.slug}`));
      }
    };
    return open([{ receptionistId: store.receptionistId, db: store }], 0);
  }

  const answerId = (message: Pick<Outgoing, 'channelId' | 'thread'>, ref: string, part: string) =>
    `ans_${createHmac('sha256', salt())
      .update(JSON.stringify([store.receptionistId, message.channelId, message.thread, ref, part]), 'utf8')
      .digest('hex')
      .slice(0, 24)}`;

  /** What was last said between us and one person, over every receptionist and channel. */
  async function between(
    files: InstallFile[],
    person: Person,
    message: Partial<Outgoing>,
    sendId: string,
  ): Promise<Known> {
    const people = JSON.stringify([...person.maybe]);
    let heard: { at: string; key: string } | undefined;
    let ours: Known['open'];
    // The fixed lines of the message this one answers belong to it, so they are not "on top of" anything.
    const { answers, channelId = '', thread = '' } = message;
    const together = new Set(
      answers === undefined ? [] : FIXED_PARTS.map((part) => answerId({ channelId, thread }, answers.ref, part)),
    );
    const seen = new Set<string>();
    for (const { receptionistId, db } of files) {
      const rows = await db.all<RecordRow>(
        `select ${RECORD_COLUMNS} from message_record where contact_id in (select value from json_each(?))
           order by at desc, seq desc limit 200`,
        [people],
      );
      for (const row of rows) if (row.direction === 'left') seen.add(row.ref);
      const lastHeard = rows.find((row) => row.direction === 'heard');
      if (lastHeard && (heard === undefined || lastHeard.at > heard.at))
        heard = { at: lastHeard.at, key: `${receptionistId}:${lastHeard.seq}` };
      const left = rows.find(
        (row) => row.direction === 'left' && row.purpose !== 'calendar' && !together.has(row.ref) && row.ref !== sendId,
      );
      // Within one file the order of writing decides; it also holds for two within one millisecond.
      if (
        left &&
        !(lastHeard && lastHeard.at === left.at && lastHeard.seq > left.seq) &&
        (ours === undefined || left.at > ours.at)
      )
        ours = {
          ref: left.ref,
          channelId: left.channelId,
          at: left.at,
          other: receptionistId !== store.receptionistId,
        };
    }
    // Handed over and not on any record yet: a crash, or another process.
    for (const send of await install().outgoing.leftTo([...person.maybe])) {
      if (send.sendId === sendId || seen.has(send.messageRef) || together.has(send.sendId)) continue;
      if (ours === undefined || send.at > ours.at)
        ours = {
          ref: send.messageRef,
          channelId: send.channelId,
          at: send.at,
          other: send.receptionistId !== store.receptionistId,
        };
    }
    return {
      open: ours !== undefined && (heard === undefined || ours.at >= heard.at) ? ours : undefined,
      heard: heard?.key ?? '',
      heardAt: heard?.at,
    };
  }

  const onTopOf = ({ ref, channelId, at, other }: NonNullable<Known['open']>): string =>
    other
      ? `another of your assistants wrote to this person on ${channelId} on ${DAY.format(new Date(at))}, and there is no answer yet`
      : `our message ${ref} on ${channelId} of ${DAY.format(new Date(at))} has no answer yet`;

  async function people(message: Pick<Outgoing, 'to'>): Promise<{ ids: string[][]; persons: Person[] }> {
    const ids = idsOf(salt(), message.to);
    if (ids.length === 0) throw new StoppedError('Not sent: it names nobody it could go to.');
    return withFiles(async (files) => ({
      ids,
      persons: await Promise.all(ids.map((of) => personOf(files, salt(), of))),
    }));
  }

  /** Throws when the message may not go; the state it was judged on otherwise. */
  async function judge(message: Outgoing, persons: Person[], sendId: string): Promise<string> {
    return withFiles(async (files) => {
      const heard: string[] = [];
      for (const person of persons) {
        const known = await between(files, person, message, sendId);
        if (known.open) throw new StoppedError(`Not sent: ${onTopOf(known.open)}. It stays here until they answer.`);
        if (message.seenAt !== undefined && known.heardAt !== undefined && known.heardAt > message.seenAt)
          throw new StoppedError(NEWER);
        heard.push(known.heard);
      }
      return heard.join('\n');
    });
  }

  async function heardIt(message: Outgoing): Promise<boolean> {
    if (message.answers === undefined) return false;
    const of = [message.channelId, threadKey(salt(), message.channelId, message.thread)];
    return (
      (await store.get(
        "select 1 from message_record where channel_id = ? and thread_id = ? and direction = 'heard' and message_ref = ?",
        [...of, threadKey(salt(), message.channelId, message.answers.ref)],
      )) !== undefined
    );
  }

  /** The rows of the record for one that left: one for each person it went to. */
  async function record(message: Outgoing, sendId: string, ids: string[][]): Promise<void> {
    const ref = message.replyId ?? sendId;
    // The replies write the row of the person a reply was held for, with the text that was sent.
    const held =
      message.replyId === undefined
        ? undefined
        : await store.get<{ contact: string }>('select contact_id as contact from held_replies where id = ?', [
            message.replyId,
          ]);
    for (const [n, of] of ids.entries()) {
      if (held !== undefined && of.includes(held.contact)) continue;
      if (n > 0 && ids.slice(0, n).some((before) => before.some((id) => of.includes(id)))) continue;
      await recordLeft(store, salt(), {
        contactId: of[0] as string,
        channelId: message.channelId,
        threadId: message.thread,
        kind: message.purpose === 'call' ? 'call' : 'message',
        ref: n === 0 && held === undefined ? ref : `${ref}:${n}`,
        purpose: message.purpose,
        at: new Date(now()).toISOString(),
        ...(message.sessionId === undefined ? {} : { sessionId: message.sessionId }),
        ...(n > 0 || message.words === undefined ? {} : { words: message.words }),
      });
    }
  }

  async function send<T>(message: Outgoing, deliver: (permit: SendPermit) => Promise<T>): Promise<T> {
    const { purpose } = message;
    const asOperator = purpose === 'operator';
    const checked = !asOperator && purpose !== 'answer';
    if (message.automatic && (message.to.emails?.length ?? 0) > 0) throw new StoppedError(MAIL_UNREAD);
    if (purpose === 'answer' && !(await heardIt(message)))
      throw new StoppedError(UNREADABLE('the message this answers'));

    const { outgoing } = install();
    const { ids, persons } = await people(message);
    const sendId =
      purpose === 'answer' && message.answers !== undefined
        ? answerId(message, message.answers.ref, message.answers.part ?? 'reply:0')
        : `snd_${newOpaqueId()}`;
    const claim = () =>
      outgoing.claim(
        {
          sendId,
          receptionistId: store.receptionistId,
          channelId: message.channelId,
          purpose,
          messageRef: message.replyId ?? sendId,
          people: ids.flat(),
          maybe: persons.flatMap((person) => [...person.maybe]),
          alone: !asOperator,
        },
        now(),
      );
    let taken = await claim();
    for (let waited = 0; taken === 'busy' && purpose === 'answer' && waited < ANSWER_WAIT_MS; waited += LOOK_AGAIN_MS) {
      await wait(LOOK_AGAIN_MS);
      taken = await claim();
    }
    if (taken === 'busy') throw new StoppedError(TAKEN);
    if (taken === 'done') throw new StoppedError('Not sent: this answer went out already.');

    let handed = false;
    const free = () => outgoing.release(sendId).catch((error) => warn(error, 'a claimed send could not be freed'));
    let value: T;
    try {
      const before = checked ? await judge(message, persons, sendId) : '';
      const permit = mintPermit({
        thread: message.thread,
        text: message.text,
        ...(message.to.emails === undefined && message.to.phones === undefined
          ? {}
          : { recipients: [...(message.to.emails ?? []), ...(message.to.phones ?? [])] }),
        async hand() {
          if (checked && (await judge(message, persons, sendId)) !== before) throw new StoppedError(NEWER);
          if (!(await outgoing.hand(sendId, now())))
            throw new NotSentError('Not sent: it took too long to reach the service. Try again.');
          handed = true;
        },
      });
      value = await deliver(permit);
    } catch (error) {
      if (!handed || surelyNotSent(error)) {
        await free();
        if (error instanceof NotSentError) throw error;
        throw new NotSentError(error instanceof Error ? error.message : 'Not sent.');
      }
      warn(error, 'a message was handed over and its end is not known');
      await note(message, sendId, ids, 'unknown');
      const unknown = new SendUnknownError(sendId, message.text, message.channelId);
      await Promise.resolve(deps.tell?.(unknown.message)).catch(() => {});
      throw unknown;
    }
    await note(message, sendId, ids, 'sent');
    return value;
  }

  /** What left is not taken back by a record that failed: the send then stays as handed over. */
  async function note(message: Outgoing, sendId: string, ids: string[][], state: 'sent' | 'unknown'): Promise<void> {
    try {
      await record(message, sendId, ids);
      await install().outgoing.settle(sendId, state, now());
    } catch (error) {
      warn(error, 'a message that left could not be written down');
    }
  }

  return {
    send,
    async draft(message, write) {
      const { persons } = await people(message);
      const open = await withFiles(async (files) => {
        for (const person of persons) {
          const known = await between(files, person, message, '');
          if (known.open) return known.open;
        }
        return undefined;
      });
      const value = await write(
        mintPermit({
          thread: message.thread,
          text: message.text,
          hand: async () => {},
        }),
      );
      return {
        value,
        ...(open === undefined ? {} : { note: `As things stand Cardea will not send this: ${onTopOf(open)}.` }),
      };
    },
  };
}
