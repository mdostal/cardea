// The one check in front of every message to an outside person (s46-gate, D179 to D181). Whatever sends asks here, and
// the channel's sending function works only with the permit it gets:
//
// 1. the operator's own mailboxes are searched for them (`mailboxes.ts`), then everybody the message goes to is claimed
//    for this one send, in the whole install;
// 2. the record of every receptionist is read for what is out to them, on any channel;
// 3. ours without an answer stops it, what they wrote after it was written stops it, what cannot be read stops it;
//    a date in it that does not fit the conversation or the calendars stops it (`date-check.ts`);
// 4. just before the service is called it is all read once more, and the send is noted as handed over. From there on
//    it counts as sent, unless the service surely refused it.
//
// `answer` (the reply to a message just heard) goes once for each part of it. `operator` (they type it themselves) is
// never stopped. Both read the receptionist's own file only. Booking, moving and cancelling (`calendar.ts`) is never stopped and is only written down.
// A message to the operator alone is none of this: notices, the daily brief, their own phones do not come here.
import {
  askContactCheck,
  type ContactCheck,
  contactKeysOf,
  UNREACHABLE_CONTACT_CHECK,
} from '../contracts/contact-check.js';
import { type SendPermit, SendUnknownError, StoppedError } from '../contracts/outgoing.js';
import { NotSentError } from '../contracts/send-approvals.js';
import { newOpaqueId } from '../log/audit.js';
import type { ReceptionistStore } from '../store/receptionist-store.js';
import { createDateCheck, type DateCheck } from './date-check.js';
import { namesTime } from './date-marks.js';
import { prepareDates } from './date-words.js';
import { installOf, UNREADABLE, withInstallFiles } from './files.js';
import { isMail, MAIL_FAILED, mustBeRead, noteMail, readMail } from './mailboxes.js';
import {
  type ChannelGate,
  idsOf,
  type Outgoing,
  type OutgoingGate,
  type OutgoingTo,
  replyPart,
  surelyNotSent,
} from './message.js';
import { type Basis, basisOf, type HeldFor, newerThan, readMark, textOf } from './newer.js';
import { answerId, type OutMessage, saidBetween, together } from './out.js';
import { mintPermit } from './permit.js';
import { type InstallFile, type Person, personOf } from './person.js';
import { recordLeft, threadKey } from './record.js';
import type { OutgoingSend } from './sends.js';

/** How long the answer in a running conversation waits for another send to the same person. */
export const ANSWER_WAIT_MS = 20_000;
const LOOK_AGAIN_MS = 250;

export const gateOf = (gate: OutgoingGate, channelId: string): ChannelGate => ({
  send: (message, deliver) => gate.send({ ...message, channelId }, deliver),
  draft: (message, write) => gate.draft({ ...message, channelId }, write),
  onTop: (reply) => gate.onTop(reply),
});

export interface GateDeps {
  now?(): number;
  salt?: string;
  /** Waits before it looks again whether the person is free. */
  wait?(ms: number): Promise<void>;
  /** How long the mailboxes may take to answer. */
  mailWaitMs?: number;
  /** How long the calendars may take to answer. */
  calendarWaitMs?: number;
  /** Tells the operator in words of ours, never of the conversation. */
  tell?(text: string): Promise<void> | void;
  warn?(error: unknown, message: string): void;
  /**
   * The shared contact check a first message asks before it leaves (PANT-4920): undefined when none is chosen.
   * A throw, like no answer, holds the message: silence is never read as free.
   */
  contactCheck?(): Promise<ContactCheck | undefined>;
}

/** The one rule for what a setting sends (D181): whether the date is right is then a person's to say, reasons or not. */
export const NAMES_TIME = 'Not sent by itself. It names a day or time, so it waits for your yes.';
const CHANGED_THERE = 'The mail you changed in your mailbox and approved has left.';
const NOT_ALL_READ = (gap: string) => `Not sent by itself. ${gap} Read it and approve it yourself.`;
/** The looks after that search, the last one just before the service is called, take it when it is not older than this. */
const SAME_LOOK_MS = 30_000;
const CONTACT_TAKEN =
  'Not sent: the shared contact check says another tool or person already has this contact, or they said no.';
const CONTACT_HOLD = (until: string | null) =>
  `Not sent: the shared contact check asks to wait${until === null ? '' : ` until ${until}`} before a first message.`;
const CONTACT_UNREACHABLE = 'Not sent: the shared contact check could not be reached. A first message waits for it.';
/** What a setting sends is searched for right before it goes: only the call to the service lies between. */
const BY_ITSELF_MS = 2_000;
/** A draft is no send. */
const DRAFT_MS = 60_000;
const readIt = (purpose: Outgoing['purpose']) =>
  purpose === 'call'
    ? 'Read it first. To call anyway, put them on a new list.'
    : 'Read it first, then approve this again (Waiting replies, or cardea replies show).';
const lower = (text: string) => text.replace(/^(Other|This|In|The|Dates|Not|Please)\b/, (word) => word.toLowerCase());
const UNSAID = 'Not sent: it does not say up to where the conversation was read.';
const TAKEN = 'Not sent: another message to this person is being sent at this moment. Try again in a minute.';
const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });

/** The id a mailbox gave the mail that left, by which a later search knows it. */
const mailId = ({ channelId }: Outgoing, value: unknown): string | undefined => {
  const { id } = (typeof value === 'object' && value !== null ? value : {}) as { id?: unknown };
  return isMail(channelId) && typeof id === 'string' && id !== '' ? id : undefined;
};

/** A call has no reply that could be approved; everything else can be let go by a yes given with this shown. */
const stays = (purpose: Outgoing['purpose']) =>
  purpose === 'call'
    ? 'It stays here until they answer.'
    : 'It stays here until they answer, or until you look at what is out and approve this there (Waiting replies, or cardea replies show).';

export function createGate(store: ReceptionistStore, deps: GateDeps = {}): OutgoingGate {
  const now = deps.now ?? Date.now;
  const warn = deps.warn ?? (() => {});
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const salt = () => {
    const known = deps.salt ?? store.contactSalt;
    if (known === undefined) throw new StoppedError(UNREADABLE('this install'));
    return known;
  };
  const install = () => installOf(store);
  const withFiles = <T>(read: (files: InstallFile[]) => Promise<T>) => withInstallFiles(store, read, warn);
  const own: InstallFile = { receptionistId: store.receptionistId, db: store };

  const between = (files: InstallFile[], person: Person, skip: readonly string[]) =>
    saidBetween(files, install().outgoing, store.receptionistId, person.maybe, new Set(skip));

  /** Reads the mailboxes for these people, where the last look is older than `maxAgeMs`. */
  const mailOf = (
    files: InstallFile[],
    persons: Person[],
    to: OutgoingTo,
    channelId: string | undefined,
    maxAgeMs?: number,
  ) =>
    readMail(
      files,
      salt(),
      {
        home: install().home,
        persons,
        emails: (to.emails ?? []).filter((email) => email.toLowerCase() !== to.own?.toLowerCase()),
        ...(channelId === undefined ? {} : { channelId }),
      },
      {
        now: now(),
        warn,
        ...(maxAgeMs === undefined ? {} : { maxAgeMs }),
        ...(deps.mailWaitMs === undefined ? {} : { waitMs: deps.mailWaitMs }),
      },
    );

  /** What the text says of days and times, for one send or draft: the calendars are read once for it. */
  const datesIn = ({ text, subject }: { text: string; subject?: string }): DateCheck =>
    createDateCheck(text, { home: install().home, subject, waitMs: deps.calendarWaitMs, warn });
  const namesDay = ({ automatic, text, subject = '' }: Outgoing): boolean =>
    automatic === true && namesTime(`${subject}\n${text}`);
  const plainly = ({ emails = [], own: mine }: OutgoingTo) =>
    emails.filter((email) => email.toLowerCase() !== mine?.toLowerCase());

  const onTopOf = ({ ref, channelId, at, other, byHand }: OutMessage): string =>
    byHand
      ? `a mail from ${other ? 'the mailbox of another assistant' : 'your own mailbox'} (${channelId}) of ${DAY.format(new Date(at))} has no answer yet`
      : other
        ? `another of your assistants wrote to this person on ${channelId} on ${DAY.format(new Date(at))}, and there is no answer yet`
        : `our message ${ref} on ${channelId} of ${DAY.format(new Date(at))} has no answer yet`;

  /** `live`: an answer, or the operator typing. It is not judged by what others said, so no other file can stop it. */
  async function people(to: OutgoingTo, live = false): Promise<{ ids: string[][]; persons: Person[] }> {
    const ids = idsOf(salt(), to);
    if (ids.length === 0) throw new StoppedError('Not sent: it names nobody it could go to.');
    const found = (files: InstallFile[]) => Promise.all(ids.map((of) => personOf(files, salt(), of, to.emails)));
    return { ids, persons: await (live ? found([own]) : withFiles(found)) };
  }

  /** Throws when the message may not go; the state it was judged on otherwise. */
  async function judge(
    message: Outgoing,
    persons: Person[],
    sendId: string,
    maxAgeMs: number,
    dates: DateCheck,
    unasked?: Set<string>,
  ): Promise<string> {
    const basis: Basis | undefined =
      message.replyId === undefined
        ? message.seenAt === undefined
          ? undefined
          : { at: message.seenAt }
        : await basisOf(store, salt(), message.replyId);
    if (basis === undefined) throw new StoppedError(UNSAID);
    return withFiles(async (files) => {
      const mail = await mailOf(files, persons, message.to, message.channelId, maxAgeMs);
      mustBeRead(mail);
      if (message.automatic && mail.gaps[0] !== undefined) throw new StoppedError(NOT_ALL_READ(mail.gaps[0].text));
      // Only a person's yes names what it was given on top of; what a setting sends has none, whatever it carries.
      const seen = await readMark(files, salt(), basis.held, message.automatic ? undefined : message.seen);
      const skip = [...together(salt(), store.receptionistId, message, basis.partsLeft), sendId];
      const heard: string[] = [];
      for (const person of persons) {
        const known = await between(files, person, skip);
        const [newer] = await newerThan(files, store.receptionistId, person.maybe, basis, seen);
        const out = known.open.find((one) => !seen.has(one));
        if (out) throw new StoppedError(`Not sent: ${onTopOf(out)}. ${stays(message.purpose)}`);
        if (newer !== undefined)
          throw new StoppedError(
            `Not sent: a new message came in from this person on ${newer.channelId} on ${DAY.format(new Date(newer.at))}, after this was written. ${readIt(message.purpose)}`,
          );
        heard.push(known.heard);
      }
      if (namesDay(message)) throw new StoppedError(NAMES_TIME);
      if (message.purpose !== 'call')
        for (const { kind, text, name } of await dates.look(files, persons, plainly(message.to), now())) {
          if (kind === 'failed' || kind === 'away') throw new StoppedError(`Not sent: ${text}`);
          if (message.automatic) throw new StoppedError(NOT_ALL_READ(text));
          // As with mail: a yes counts for what it was shown with. Without one, or in words that stand only in the
          // draft in their mailbox (their own change, or its subject), only what is wrong stops it.
          const { held } = basis;
          const changed = isMail(message.channelId) && held !== undefined && held.text !== textOf(message.text);
          const inMailbox =
            changed ||
            (isMail(message.channelId) && held !== undefined && (message.subject ?? '') !== (held.subject ?? ''));
          if (!changed && held !== undefined && seen.names(name)) continue;
          if (held === undefined || inMailbox ? kind === 'wrong' || kind === 'unsure' : true)
            throw new StoppedError(
              `Not sent: ${lower(text)} ${inMailbox ? 'Change it in your mailbox, or send it from there yourself.' : readIt(message.purpose)}`,
            );
          if (inMailbox) unasked?.add(text);
        }
      // A yes covers what could not be read only where that was said to whoever gave it.
      const unsaid = basis.held === undefined ? undefined : mail.gaps.find((gap) => !seen.names(gap.name));
      if (unsaid !== undefined) throw new StoppedError(`Not sent: ${lower(unsaid.text)} ${readIt(message.purpose)}`);
      return heard.join('\n');
    });
  }

  /** The newest of ours without an answer that `mark` does not name, in words. */
  const outTo = (
    persons: Person[],
    skip: readonly string[],
    say: (out: OutMessage) => string,
    held?: HeldFor,
    mark?: string,
    mail?: (files: InstallFile[]) => Promise<string | undefined>,
  ): Promise<string | undefined> =>
    withFiles(async (files) => {
      const unread = await mail?.(files);
      if (unread !== undefined) return unread;
      const seen = await readMark(files, salt(), held, mark);
      for (const person of persons) {
        const out = (await between(files, person, skip)).open.find((one) => !seen.has(one));
        if (out) return say(out);
      }
      return undefined;
    });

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

  /** An operator may have put another address into the draft: what is shown before the next yes is about that one. */
  async function noteAddress({ replyId, to }: { replyId?: string; to: OutgoingTo }): Promise<void> {
    const [email, ...others] = to.emails ?? [];
    if (replyId === undefined || email === undefined || others.length > 0) return;
    await store.run('update held_replies set mail_to = ? where id = ? and mail_to is not ?', [email, replyId, email]);
  }

  /** Asks the shared contact check about everyone a first message is to; anything but free holds it (PANT-4920). */
  async function contactDoor(to: OutgoingTo): Promise<void> {
    if (deps.contactCheck === undefined) return;
    const checker = await deps.contactCheck().catch(() => UNREACHABLE_CONTACT_CHECK);
    if (checker === undefined) return;
    const own = to.own?.toLowerCase();
    for (const who of contactKeysOf({ emails: (to.emails ?? []).filter((email) => email.toLowerCase() !== own) })) {
      const answer = await askContactCheck(checker, who);
      if (answer.state === 'free') continue;
      throw new StoppedError(
        answer.state === 'taken'
          ? CONTACT_TAKEN
          : answer.state === 'hold'
            ? CONTACT_HOLD(answer.until)
            : CONTACT_UNREACHABLE,
      );
    }
  }

  async function send<T>(message: Outgoing, deliver: (permit: SendPermit) => Promise<T>): Promise<T> {
    const { purpose } = message;
    const asOperator = purpose === 'operator';
    const checked = !asOperator && purpose !== 'answer';
    if (purpose === 'answer' && !(await heardIt(message)))
      throw new StoppedError(UNREADABLE('the message this answers'));

    if (purpose === 'first') await contactDoor(message.to);
    const { outgoing } = install();
    if (checked) await prepareDates();
    await noteAddress(message);
    const { ids, persons } = await people(message.to, !checked);
    const maxAgeMs = message.automatic ? BY_ITSELF_MS : SAME_LOOK_MS;
    // The mailboxes are searched before the person is claimed: an answer in a running chat waits for a claim, and never
    // for a search. What comes in meanwhile the two looks below find on the record.
    const dates = datesIn(message);
    if (checked)
      await withFiles(async (files) => {
        const [mail] = await Promise.all([
          mailOf(files, persons, message.to, message.channelId, 0),
          purpose === 'call' || namesDay(message) ? [] : dates.look(files, persons, plainly(message.to), now()),
        ]);
        mustBeRead(mail);
      });
    const sendId =
      purpose === 'answer' && message.answers !== undefined
        ? answerId(salt(), store.receptionistId, message, message.answers.ref, message.answers.part ?? replyPart(0))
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

    /** What a yes in the mailbox could not have been shown: said once the message is out. */
    const unasked = new Set<string>();
    let handed = false;
    const free = () => outgoing.release(sendId).catch((error) => warn(error, 'a claimed send could not be freed'));
    let value: T;
    try {
      const before = checked ? await judge(message, persons, sendId, maxAgeMs, dates, unasked) : '';
      const permit = mintPermit({
        thread: message.thread,
        text: message.text,
        ...(message.to.emails === undefined && message.to.phones === undefined
          ? {}
          : { recipients: [...(message.to.emails ?? []), ...(message.to.phones ?? [])] }),
        async hand() {
          if (checked && (await judge(message, persons, sendId, maxAgeMs, dates)) !== before)
            throw new StoppedError(`Not sent: a new message came in from this person just now. ${readIt(purpose)}`);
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
    await note(message, sendId, ids, 'sent', mailId(message, value));
    if (unasked.size > 0)
      await Promise.resolve(deps.tell?.(`${CHANGED_THERE} ${[...unasked].join(' ')}`)).catch((error) =>
        warn(error, 'the operator could not be told what was not checked'),
      );
    return value;
  }

  /** What left is not taken back by a record that failed: the send then stays as handed over. */
  async function note(
    message: Outgoing,
    sendId: string,
    ids: string[][],
    state: 'sent' | 'unknown',
    mail?: string,
  ): Promise<void> {
    try {
      if (mail !== undefined && message.replyId !== undefined) await noteMail(store, salt(), message.replyId, mail);
      await record(message, sendId, ids);
      await install().outgoing.settle(sendId, state, now());
    } catch (error) {
      warn(error, 'a message that left could not be written down');
    }
  }

  return {
    send,
    async draft(message, write) {
      await noteAddress(message);
      const { persons } = await people(message.to);
      let note: string | undefined;
      if (message.replyId === undefined) {
        const skip = together(salt(), store.receptionistId, message);
        note = await outTo(
          persons,
          skip,
          (out) => `As things stand Cardea will not send this: ${onTopOf(out)}.`,
          undefined,
          undefined,
          async (files) => {
            const { failed, away, why } = await mailOf(files, persons, message.to, message.channelId, DRAFT_MS);
            const missing = [...failed, ...away];
            return missing.length > 0 ? MAIL_FAILED(missing, why) : undefined;
          },
        );
        // What is only not known is said beside the draft in Cardea; it may still go into the mailbox.
        const odd =
          note === undefined
            ? (await withFiles((files) => datesIn(message).look(files, persons, plainly(message.to), now()))).find(
                ({ kind }) => kind !== 'gap',
              )
            : undefined;
        if (odd !== undefined) note = `As things stand Cardea will not send this: ${lower(odd.text)}`;
      } else await judge({ ...message, purpose: 'reply', replyId: message.replyId }, persons, '', 0, datesIn(message));
      if (note !== undefined) return { note };
      const { thread, text } = message;
      return { value: await write(mintPermit({ thread, text, hand: async () => {} })) };
    },
    async onTop({ to, replyId, seen: mark, look }) {
      const { persons } = await people(to);
      const basis = await basisOf(store, salt(), replyId);
      return outTo(persons, [], onTopOf, basis?.held, mark, async (files) => {
        // A mailbox that does not answer says nothing about the draft: it stays where it is.
        if (look) await mailOf(files, persons, to, undefined, 0);
        return undefined;
      });
    },
  };
}
