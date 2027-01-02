// One Gmail connection (PANT-2937): a history cursor per mailbox and account, read every
// `poll_seconds` with jitter, in every audience. Each new inbound message becomes a turn in its
// thread's text session. A message Cardea may not draft for (the connection only observes, the
// thread is the operator's or another tool's, it is Spam, or somebody is drafting in it) is still
// handed to the runner, marked as observed: it joins the session and nothing is drafted. Only the
// first run of a connection reads back `rescan_days`; after that a cursor Gmail no longer knows
// resumes from the newest message and leaves a gap note, and nothing older is read again.
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ScopeStorage } from '@cardea/conversation';
import { type Autonomy, draftsIn, sendsOnApproval } from '../../../channels/autonomy.js';
import type { ChannelContext, OutboundDraft } from '../../../channels/kind.js';
import type { HeldReplyDraft, SessionBeginning } from '../../../channels/text/runner.js';
import { CalendarReadError } from '../../../contracts/calendar.js';
import type { InboundEvent, InboundSink, MessageChannelParts } from '../../../contracts/index.js';
import { mailAddress } from '../../../contracts/mail-address.js';
import {
  type KeptDraft,
  type KeptMail,
  type SendPermit,
  SendUnknownError,
  StoppedError,
} from '../../../contracts/outgoing.js';
import { type HeldDraftContent, NotSentError } from '../../../contracts/send-approvals.js';
import type { ObserveReasonNote } from '../../../events/types.js';
import { ownMailboxPermits } from '../../../outgoing/permit.js';
import type { RecipientIdentity } from '../../../policy/identity.js';
import { memoryThreadOwners, type OwnerChange, type ThreadOwners } from '../../../threads/owners.js';
import type { MailMessage, VettedMail } from '../../../triage/mail.js';
import type { GmailApi } from './api.js';
import {
  attachmentsOf,
  compose as composed,
  draft as drafted,
  header,
  headersOnly,
  inspect,
  isOurs,
  isReceived,
  type Mail,
  MailRequestError,
  mailIdentity,
  metadata,
  nameless,
  outgoing,
  passesBy,
  readMail,
  senderOf,
} from './mail.js';
import { type MailSettings, signed } from './settings.js';

interface Waiting {
  /** The draft in the mailbox; empty for one Cardea keeps itself, because the check stopped it (s46-approve). */
  draft: string;
  /** Which version of the draft is ours: another one means somebody changed it. */
  stamp?: string | undefined;
  /** Why it is being taken out of the mailbox: finished after a stop. */
  back?: string;
  /** The operator was told that it cannot be taken out just now. */
  stuck?: true;
  /** What the operator was told about a draft they changed, once. */
  told?: string;
  thread: string;
  session: string;
  held: string;
  /** The message a reply answers; empty for a mail Cardea starts (PANT-2939). */
  parent: string;
  /** For a mail Cardea starts: how many mails of the thread were sent when its draft was made. */
  outbound?: number;
  /** For a mail Cardea starts: how many mails of the thread neither we sent nor are drafts (PANT-3807). */
  heard?: number;
}

/** A draft of ours that nothing belongs to any more: its reply went out, was dropped, or has another draft. */
interface Leftover {
  draft: string;
  parent: string;
  stamp?: string | undefined;
  held: string;
  /** The operator was told that it is still there. */
  told?: true;
}

/** A draft that is being written into the mailbox: what finds it again when Cardea stops before it is noted. */
interface Writing {
  thread: string;
  session: string;
  parent: string;
  to: string;
  /** A digest of its text. */
  text: string;
  at: number;
  seen?: string | undefined;
  outbound?: number;
  heard?: number;
  /** The operator changed the first draft before Cardea found it: it is theirs, and still there. */
  changed?: true;
}

/** An answer of the model on its way into the mailbox. */
type Pending = HeldReplyDraft & {
  created?: { draft: string; parent: string; to?: string; stamp?: string; note?: string; kept?: KeptMail };
};

/** How long, and how often, a thread the server does not give is asked for again: a computer that slept did not ask. */
const GIVE_UP_MS = 60 * 60 * 1000;
const GIVE_UP_TRIES = 10;
/** So many threads refused one after the other may be the server and not the mail: a thread it gave before tells. */
const SERVER_AWAY = 3;
/** So many when it gave none yet; then so many of the later threads are asked for, others at every poll. */
const NEVER_GAVE = 10;
const PROBES = 3;
/** So many earlier mails of one thread are read with a new one; when there are more, nothing is written in it yet. */
const OLDER_READ = 20;

/** A mail of a thread that someone else sent: neither ours nor a draft. */
const heardIn = (messages: readonly { labelIds: readonly string[] }[]): number =>
  messages.filter((m) => !m.labelIds.includes('SENT') && !m.labelIds.includes('DRAFT')).length;

/** A new mail to prepare as a draft (PANT-2939): never sent from here. */
export interface ComposeMessage {
  to: string;
  subject: string;
  text: string;
  sessionId: string;
  contactId: string;
  /** The thread of an earlier mail of ours, for a follow-up in it. */
  thread?: string | undefined;
}

/** What a connection may do with mail (PANT-2940): one of the autonomy modes. */
export type MailAutonomy = Autonomy;

/** A stretch of history that could not be read: Gmail no longer knew the cursor. */
export interface GapNote {
  at: string;
  from: string;
  to: string;
}
const GAPS_KEPT = 20;

export interface MailboxContext {
  stayOut: NonNullable<ChannelContext['stayOut']>;
  audience: ChannelContext['audience'];
  mailbox: NonNullable<ChannelContext['mailbox']>;
  resume(session: string): void;
  settled(): Promise<void>;
  /** Tells the operator something in words of ours. */
  tell?: ChannelContext['tell'];
  onError(error: Error): void;
  wait?(signal: AbortSignal): Promise<void>;
  /** The connection's account label; absent for the default account. Keeps two links of one address apart. */
  account?: string;
  /** Who answers each thread of this connection; in memory when absent. */
  threads?: ThreadOwners;
  /** What the connection may do now; by default it drafts only while it serves guests. */
  autonomy?(): MailAutonomy;
  /** The check every draft and every mail to somebody passes (s46-gate); without it Cardea writes and sends none. */
  gate?: ChannelContext['gate'];
  /** The leak guard every mail passes before Cardea sends it; without it Cardea sends nothing. */
  outbound?(draft: OutboundDraft): Promise<boolean>;
  /** Publishes that a held reply was sent, on its session. */
  sent?(sessionId: string, held: string, automatic: boolean): void;
  /** Publishes a change of who answers a thread on the session of the message that showed it. */
  announce?(sessionId: string, change: OwnerChange): void;
  /** Told when a gap was noted. */
  mismatch?(sessionId: string): void;
  gap?(note: GapNote): void;
  /**
   * Inbound triage (PANT-2985): routes each message before it is handed over, observe-only included, and
   * records the route in the session it was taken into (`sessionId` undefined: none was opened). Absent,
   * nothing is routed.
   */
  inbound?: {
    vet(message: MailMessage): Promise<VettedMail>;
    record(vetted: VettedMail, sessionId: string | undefined, routed: boolean): Promise<void>;
  };
  /**
   * A message arrived in `thread` (PANT-2939): lets a dispatch that started the thread note the reply,
   * or a scam signal. Told once per message, whatever the connection does with it.
   */
  dispatch?: { inbound(event: { thread: string; ref: string; scam: boolean }): Promise<void> };
  /**
   * A message arrived from `sender` (PANT-3540): lets the one-page summary a heard-out seller or would-be partner
   * was asked for be filed onto their record. Not told about Spam or a scam.
   */
  onePager?: { inbound(mail: { sender: string; text: string }): Promise<void> };
  /** For the jitter of the poll interval; Math.random by default. */
  random?(): number;
}

/** While a draft waits in the mailbox, the mail with its person is searched this often, for a few drafts each round. */
const LOOK_AGAIN_MS = 15 * 60_000;
const LOOKS_A_ROUND = 3;

const UNREAD_IN = 'a new mail is in this thread that Cardea has not read yet. Try again in a minute.';
const PASSED_IN =
  'a mail in this thread is one Cardea has not read. Look at it in your mailbox and answer it there yourself.';
const LONG_IN = 'this thread is too long for Cardea to read in full. Answer it in your mailbox yourself.';
const HIDDEN_IN =
  'a mail in this thread is one Cardea could not read. Look at it in your mailbox and answer it there yourself.';
/** Mail whose sender cannot be read is told of once in this time: spam comes in heaps. */
const UNREADABLE_AGAIN_MS = 24 * 60 * 60_000;
/** What the operator is told of a new mail that Cardea does not answer because of the others in its thread. */
const NOT_ANSWERED = {
  unread: 'A new mail came in a thread with an earlier mail that Cardea could not read',
  long: 'A new mail came in a thread that is too long to read in full',
  several: 'Several people wrote in one thread before Cardea could read it',
};
const UNCLEAR_TO = 'Cardea cannot read whom this draft goes to; write the addresses in it again in Gmail';
const KEPT_HERE =
  'It is kept in Cardea, not in your mailbox: edit it, drop it or approve it in Waiting replies (cardea replies show).';
/** What a yes says on a connection that only drafts. */
const WRITTEN =
  'Written into your mailbox as a draft. Cardea does not send mail on this connection: send it there by hand.';

/** A draft made just now may not be on the mailbox's list yet. */
const LISTED_MS = 60_000;

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

// Both mailbox transports feed the same thread, triage and held-reply state machine.
// Only Gmail supplies approval and send operations.
export type MailApi = Omit<
  GmailApi,
  'send' | 'post' | 'draft' | 'bytes' | 'compose' | 'thread' | 'exists' | 'search' | 'find' | 'open'
> &
  Partial<Pick<GmailApi, 'send' | 'post' | 'draft' | 'bytes' | 'compose' | 'search' | 'find' | 'open'>> & {
    exists(draft: string, parent: string): Promise<boolean>;
    thread(thread: string, parent?: string): ReturnType<GmailApi['thread']>;
    /** A mail that `thread` gave without its text, in full; undefined when it is gone. */
    whole?(message: Awaited<ReturnType<GmailApi['thread']>>[number]): Promise<typeof message | undefined>;
    namespace?: string;
    wait?(signal: AbortSignal): Promise<void>;
    close?(): void;
  };

export function gmailChannel(api: MailApi, storage: ScopeStorage, s: MailSettings, ctx: MailboxContext) {
  const stop = new AbortController();
  const threads = ctx.threads ?? memoryThreadOwners();
  const autonomy = ctx.autonomy ?? (() => (ctx.audience() === 'guests' ? 'draft_only' : 'observe_only'));
  const drafts = () => draftsIn(autonomy());
  let address = '';
  let prefix = '';
  let waiting: Waiting[] = [];
  /** The messages being handed to the runner as observed, by reference, and why. */
  const observing = new Map<string, ObserveReasonNote>();
  /** What `host.begin` is told about the sender of each message being handed over, by reference. */
  const beginnings = new Map<string, SessionBeginning>();
  /** When each message being handed over reached the mailbox, by reference. */
  const received = new Map<string, string>();
  /** The triage decision of each message being handed over, until it is recorded. */
  const vetting = new Map<string, { vetted: VettedMail; routed: boolean; recorded: boolean }>();
  const mismatches = new Set<string>();
  const announcing = new Set<Promise<void>>();
  /** Since when, and how often, the server did not give a thread, by its id, or take an answer, by its mail. */
  const misses = new Map<string, { since: number; tries: number }>();
  /** The last thread the server gave: when several fail, it shows whether the server still answers. */
  let given: string | undefined;
  /** How many later threads were asked for while none was ever given: every one gets its turn. */
  let probed = 0;
  /** What is noted once in the log, until it works again. */
  const logged = new Set<string>();
  const save = () => storage.set(prefix + 'waiting', JSON.stringify(waiting));
  const stored = async <T>(key: string, none: T): Promise<T> => {
    const raw = await storage.get(prefix + key);
    return raw === undefined ? none : (JSON.parse(raw) as T);
  };
  /** Changes of one list in the storage, one after the other: the poll and a yes both make them. */
  let turn: Promise<unknown> = Promise.resolve();
  const change = <T>(key: string, none: T, how: (now: T) => T): Promise<void> => {
    const next = turn.then(async () => {
      await storage.set(prefix + key, JSON.stringify(how(await stored(key, none))));
    });
    turn = next.catch(() => {});
    return next;
  };
  const NO_LEFTOVERS: Leftover[] = [];
  const NO_WRITING: Record<string, Writing> = {};
  /** The replies whose draft is being written at this moment. */
  const busy = new Set<string>();

  /** Its reply is done with: the draft that still lies in the mailbox is taken out as soon as that works. */
  async function leaveBehind({ draft, parent, stamp, held }: Pick<Waiting, 'draft' | 'parent' | 'stamp' | 'held'>) {
    if (draft === '') return;
    await change('leftovers', NO_LEFTOVERS, (all) => [
      ...all.filter((one) => one.draft !== draft),
      { draft, parent, held, ...(stamp === undefined ? {} : { stamp }) },
    ]);
  }

  /** Takes out drafts nothing belongs to any more, and tells the operator of one that stays. Never throws. */
  async function clearLeftovers() {
    for (const one of await stored('leftovers', NO_LEFTOVERS)) {
      const settle = () => change('leftovers', NO_LEFTOVERS, (all) => all.filter((it) => it.draft !== one.draft));
      try {
        const removed = one.stamp !== undefined && (await api.remove(one.draft, one.parent, one.stamp));
        // In an IMAP folder a mail never changes: one that is not there under its number is gone.
        const there = !removed && !api.namespace && (await api.exists(one.draft, one.parent));
        await settle();
        if (there)
          await ctx.tell?.(
            `An older draft (${one.held}) is still in your mailbox, because it was changed there. Its reply is done with: do not send it, delete it there.`,
          );
      } catch {
        if (one.told) continue;
        await change('leftovers', NO_LEFTOVERS, (all) =>
          all.map((it) => (it.draft === one.draft ? { ...it, told: true as const } : it)),
        );
        await ctx.tell?.(
          `An older draft (${one.held}) could not be deleted from your mailbox. Its reply is done with: do not send it there. Cardea keeps trying to delete it.`,
        );
      }
    }
  }

  /**
   * Finds the draft of a reply that was being written when Cardea stopped, or when the mailbox never answered. True when
   * it is there and belongs to the reply again; false when there is none. Throws when nobody can say yet.
   */
  async function findWritten(held: string, writing: Writing): Promise<boolean> {
    const { to, parent, seen, thread } = writing;
    const drafts = (await api.drafts(to, parent)).filter(
      ({ message }) => parent === '' || header(message.payload, 'in-reply-to') === parent,
    );
    const mine = drafts.find(({ message }) => {
      const { text, recipients } = outgoing(message.payload);
      return digest(text) === writing.text && recipients.join() === (mailAddress(to) ?? to);
    });
    if (mine === undefined && Date.now() - writing.at < LISTED_MS)
      throw new Error('This draft was being written into your mailbox just now; try again in a minute');
    const kept = await ctx.mailbox.kept(held);
    const current = kept !== undefined && digest(kept.text.replaceAll('\r', '')) === writing.text;
    if (mine !== undefined) {
      const { draft, stamp, message } = mine;
      const listed = waiting.some((w) => w.held === held && w.draft !== '');
      if (current) {
        await placeDraft(
          {
            draft,
            stamp,
            thread: thread === '' && !api.namespace ? message.threadId : thread,
            session: writing.session,
            held,
            parent,
            ...(writing.outbound === undefined ? {} : { outbound: writing.outbound, heard: writing.heard ?? 0 }),
          },
          seen,
        );
      } else if (kept !== undefined || !listed) await leaveBehind({ draft, stamp, parent, held });
    }
    // Another one that was made or changed since: most likely the first, with the operator's own words in it.
    const changed =
      writing.changed === true ||
      (mine === undefined &&
        kept !== undefined &&
        drafts.some(
          ({ draft, stamp, message }) =>
            Number(message.internalDate ?? Date.now()) >= writing.at - LISTED_MS &&
            !waiting.some((w) => w.draft === draft || (stamp !== undefined && w.stamp === stamp)),
        ));
    if (mine !== undefined && current && changed) await tellOfFirst(held);
    // Kept until the second is written, which is when the operator has to hear of the first.
    await change('writing', NO_WRITING, ({ [held]: _, ...others }) =>
      changed && mine === undefined ? { ...others, [held]: { ...writing, changed: true as const } } : others,
    );
    return mine !== undefined && current;
  }

  const tellOfFirst = async (held: string) =>
    ctx.tell?.(
      `The draft (${held}) is written into your mailbox, and another draft to the same person is there: most likely the first one, which you changed before Cardea could note it. Cardea leaves that one alone. Send one of the two and delete the other.`,
    );

  /** The draft of a kept reply lies in the mailbox now; an older one of it goes. */
  async function placeDraft(item: Waiting, seen: string | undefined) {
    if (item.parent !== '') await storage.set(draftedKey(item.parent), '1');
    for (const older of waiting.filter((w) => w.held === item.held && w.draft !== item.draft)) await leaveBehind(older);
    waiting = waiting.filter((w) => w.held !== item.held);
    waiting.push(item);
    await save();
    await ctx.mailbox.placed(item.held, item.thread, WRITTEN, seen);
  }
  const draftedKey = (parent: string) => prefix + 'drafted/' + digest(parent);

  /** When the mail with the person of a waiting draft was last searched, by the reply. */
  const looked = new Map<string, number>();
  async function reconcile() {
    let looks = 0;
    await clearLeftovers();
    for (const [held, writing] of Object.entries(await stored('writing', NO_WRITING)))
      if (writing.changed) {
        if (!(await ctx.mailbox.waits(held))) await change('writing', NO_WRITING, ({ [held]: _, ...others }) => others);
      } else if (!busy.has(held)) await findWritten(held, writing).catch(() => {});
    for (const held of looked.keys()) if (!waiting.some((w) => w.held === held)) looked.delete(held);
    for (const item of [...waiting]) {
      try {
        await settleWaiting(item);
        logged.delete(item.held);
      } catch (error) {
        if (!(error instanceof MailRequestError)) throw error;
        // It keeps waiting: nobody can say whether it was sent. The other threads do not wait for it.
        logOnce(item.held, `A waiting draft could not be looked at (${error.reason})`);
      }
    }

    async function settleWaiting(item: Waiting) {
      if (item.draft === '') {
        // Kept here: it was sent, dropped or ran out in Cardea.
        if (await ctx.mailbox.waits(item.held)) return;
        waiting = waiting.filter((w) => w !== item);
        await save();
        ctx.resume(item.session);
        return;
      }
      // It was to be taken back, and its reply went out or was dropped meanwhile: nobody may send it any more.
      if (item.back !== undefined && !(await ctx.mailbox.waits(item.held))) {
        await leaveBehind(item);
        waiting = waiting.filter((w) => w !== item);
        await save();
        ctx.resume(item.session);
        await clearLeftovers();
        return;
      }
      if (await api.exists(item.draft, item.parent)) {
        const look = looks < LOOKS_A_ROUND && Date.now() - (looked.get(item.held) ?? 0) >= LOOK_AGAIN_MS;
        if (look) {
          looks++;
          looked.set(item.held, Date.now());
        }
        await standsOnTop(item, look);
        return;
      }
      const messages = await api.thread(item.thread, item.parent);
      const sentMessages = messages.filter((m) => m.labelIds.includes('SENT'));
      // A reply is found by its In-Reply-To; a dispatch's new thread (PANT-2939) by one more sent message.
      const sent =
        item.outbound === undefined
          ? sentMessages.find((m) => isOurs(m) && header(m.payload, 'in-reply-to') === item.parent)
          : sentMessages.length > item.outbound
            ? sentMessages.at(-1)
            : undefined;
      if (!sent && item.back !== undefined && (await ctx.mailbox.kept(item.held)) !== undefined) {
        await keptHere(item);
        return;
      }
      // IMAP reconciles with headers alone, so the final text may be unknown.
      const text = sent ? outgoing(sent.payload).text : undefined;
      // It counts from when it was sent, not from this look: their answer may be here already.
      const sentAt = Number(sent?.internalDate);
      const at = sentAt > 0 ? new Date(Math.min(sentAt, Date.now())) : undefined;
      await ctx.mailbox.finish(item.held, !!sent, text || undefined, at, sent?.id);
      waiting = waiting.filter((w) => w !== item);
      await save();
      ctx.resume(item.session);
    }
  }

  function logOnce(key: string, what: string) {
    if (logged.has(key)) return;
    logged.add(key);
    ctx.onError(new Error(what));
  }

  /** Counts one more try that failed for now; true when it was tried long and often enough. */
  function givesUp(key: string): boolean {
    const { since, tries } = misses.get(key) ?? { since: Date.now(), tries: 0 };
    misses.set(key, { since, tries: tries + 1 });
    if (tries + 1 < GIVE_UP_TRIES || Date.now() - since < GIVE_UP_MS) return false;
    return misses.delete(key);
  }

  /** The draft is out of the mailbox and waits in Cardea. */
  async function keptHere(item: Waiting) {
    item.draft = '';
    delete item.stamp;
    delete item.back;
    delete item.told;
    delete item.stuck;
    await save();
  }

  /**
   * A draft in the mailbox that a later message of ours makes wrong could still be sent there by hand (s46-approve). It
   * is taken back when it is as Cardea wrote it; one that somebody changed is theirs, stays, and the operator is told.
   */
  async function standsOnTop(item: Waiting, look: boolean) {
    const held = item.held;
    const kept = item.back === undefined ? undefined : await ctx.mailbox.kept(held);
    const draft = item.stamp === undefined ? undefined : await api.unchanged(item.draft, item.parent, item.stamp);
    const to = kept?.mail.to ?? (draft === undefined ? undefined : outgoing(draft.payload).recipients[0]);
    const contactId = await ctx.mailbox.contact(held);
    if (contactId === undefined) return;
    const why =
      item.back ??
      (await ctx.gate?.onTop({
        to: { contactIds: [contactId], ...(to === undefined ? {} : { emails: [to] }) },
        replyId: held,
        seen: await ctx.mailbox.yes(held),
        look,
      }));
    if (why === undefined || item.told === why) return;
    if (draft !== undefined && to !== undefined && item.stamp !== undefined) {
      item.back = why;
      await save();
      const mail: KeptMail = kept?.mail ?? {
        to,
        subject: header(draft.payload, 'subject'),
        parent: item.parent,
        ...(item.outbound === undefined ? {} : { outbound: item.outbound, heard: item.heard }),
      };
      const reason = `Taken out of your mailbox: ${why}. ${KEPT_HERE}`;
      if (!(await ctx.mailbox.keep(held, mail, reason))) return;
      let removed: boolean;
      try {
        removed = await api.remove(item.draft, item.parent, item.stamp);
      } catch {
        // Tried again at every look. Meanwhile the copy in Cardea is the one that counts.
        if (item.stuck) return;
        item.stuck = true;
        await save();
        await ctx.tell?.(
          `A mail draft (${held}) could not be taken out of your mailbox yet: ${why}. Do not send it there. Cardea keeps trying.`,
        );
        return;
      }
      if (removed) {
        await keptHere(item);
        await ctx.tell?.(`A mail draft (${held}) was taken out of your mailbox: ${why}. ${KEPT_HERE}`);
        return;
      }
    }
    const still =
      item.stamp === undefined ? 'Cardea cannot tell whether it was changed there' : 'because it was changed there';
    const reason = `This draft is still in your mailbox, ${still}. Before you send it: ${why}.`;
    if ((await ctx.mailbox.kept(held)) !== undefined) await ctx.mailbox.placed(held, item.thread, reason);
    else await ctx.mailbox.remark(held, reason);
    delete item.back;
    item.told = why;
    await save();
    await ctx.tell?.(`${reason} (${held})`);
  }

  const isSeen = async (ref: string) => (await storage.get(`${prefix}seen/${ref}`)) !== undefined;
  const isLeftOut = async (ref: string) => (await storage.get(`${prefix}left-out/${ref}`)) !== undefined;
  type Messages = Awaited<ReturnType<MailApi['thread']>>;

  /** The thread, with the text of the mails nobody read yet where the mailbox gave only their headers. */
  async function readThread(thread: string): Promise<Messages> {
    const messages = await api.thread(thread);
    if (!api.whole) return messages;
    const all: Messages = [];
    let asked = 0;
    for (const m of messages) {
      const fetch =
        isReceived(m) && headersOnly(m) && !(await isSeen(m.id)) && !(await isLeftOut(m.id)) && asked++ < OLDER_READ;
      const whole = fetch ? await api.whole(m) : m;
      if (whole !== undefined) all.push(whole);
    }
    return all;
  }

  /** The thread as it reads now, with which of its sent replies were Cardea's drafts. */
  async function look(thread: string, read?: Messages) {
    const messages = read ?? (await readThread(thread));
    const ours = new Set<string>();
    for (const m of messages) {
      const parent = m.labelIds.includes('SENT') ? header(m.payload, 'in-reply-to') : '';
      if (parent && (await storage.get(draftedKey(parent)))) ours.add(parent);
    }
    const seen = inspect(messages, address, s, (parent) => ours.has(parent));
    if (!seen) return;
    const handed = seen.operatorSent ? await threads.dispatchedAt?.(thread) : undefined;
    const mismatch =
      handed !== undefined &&
      messages.some((m) => isOurs(m) && Number(m.internalDate) > handed && !ours.has(header(m.payload, 'in-reply-to')));
    const older = await olderUnread(messages, seen.mail.ref);
    const hidden = (await hiddenIn(messages, seen.mail.ref)) ?? (older.length > OLDER_READ ? 'long' : undefined);
    return { ...seen, mismatch, hidden, older: older.slice(0, OLDER_READ) };
  }

  /** The earlier mails of the thread that can be read and were not yet, oldest first. */
  async function olderUnread(messages: Messages, now: string) {
    const older: { mail: Mail; answered: boolean }[] = [];
    const lastSent = messages.findLastIndex(isOurs);
    for (const [n, m] of messages.entries()) {
      if (m.id === now || !isReceived(m) || headersOnly(m) || m.labelIds.includes('SPAM')) continue;
      if ((await isSeen(m.id)) || (await isLeftOut(m.id))) continue;
      const mail = readMail(m, address, s);
      if (typeof mail !== 'string') older.push({ mail, answered: n < lastSent });
    }
    return older;
  }

  /**
   * Somebody wrote a mail in the thread whose text Cardea never had: it was left out, has no text Cardea can read, or
   * only its headers are known because the thread is too long. `now`: the mail that is being read.
   */
  async function hiddenIn(messages: Messages, now?: string): Promise<'unread' | 'long' | undefined> {
    let long = false;
    for (const m of messages) {
      if (m.id === now || !isReceived(m)) continue;
      // Never handed over, also where an older version noted it as seen.
      if (nameless(m) && readMail(m, address, s) === 'unread') return 'unread';
      if (await isSeen(m.id)) continue;
      const outlined = headersOnly(m) && !api.namespace;
      if ((await isLeftOut(m.id)) || (!outlined && (headersOnly(m) || readMail(m, address, s) === 'unread')))
        return 'unread';
      long ||= outlined;
    }
    return long ? 'long' : undefined;
  }
  const hiddenWhy = async (messages: Messages): Promise<string | undefined> => {
    const hidden = await hiddenIn(messages);
    return hidden && (hidden === 'long' ? LONG_IN : HIDDEN_IN);
  };

  /** The new mails of a thread that Cardea has and cannot read, and that are not noted yet. */
  async function unopened(messages: Messages, refs: ReadonlyMap<string, string>) {
    if (messages.some((m) => m.labelIds.includes('TRASH'))) return [];
    const found: Messages = [];
    for (const m of messages) {
      if (!refs.has(m.id) || !isReceived(m) || m.labelIds.includes('SPAM')) continue;
      if ((headersOnly(m) && !api.namespace && !nameless(m)) || readMail(m, address, s) !== 'unread') continue;
      if (!(await isSeen(m.id)) && !(await isLeftOut(m.id))) found.push(m);
    }
    return found;
  }
  /** A new mail that somebody may wait for, of a thread too long to read: only its headers are known. */
  async function outlined(messages: Messages, refs: ReadonlyMap<string, string>): Promise<boolean> {
    if (api.namespace || messages.some((m) => m.labelIds.includes('TRASH'))) return false;
    for (const m of messages.slice(messages.findLastIndex(isOurs) + 1)) {
      if (!refs.has(m.id) || !isReceived(m) || m.labelIds.includes('SPAM') || !headersOnly(m)) continue;
      if (readMail(m, address, s) !== 'passed' && !(await isSeen(m.id))) return true;
    }
    return false;
  }
  type Look = NonNullable<Awaited<ReturnType<typeof look>>>;
  /** Somebody else wrote in the thread too: their words are kept apart, so the one answered never gets them. */
  const several = (seen: Look) => seen.older.some(({ mail }) => mail.sender !== seen.mail.sender);

  /** Why a thread may only be observed, or undefined when Cardea may draft in it. */
  async function observeWhy(thread: string, seen: Look): Promise<ObserveReasonNote | undefined> {
    if (seen.mismatch) return 'other_tool';
    if (seen.observe) return seen.observe;
    let owner = await threads.get(thread);
    // The operator wrote in it and Cardea had not been handed it: theirs from now on.
    if (owner === undefined && seen.operatorSent) owner = await threads.detect(thread, 'operator');
    if (owner === 'operator' || owner === 'other_tool') return owner;
    if (!drafts()) return 'observe_only';
    if (seen.hidden !== undefined) return 'unread_mail';
    return several(seen) ? 'several_wrote' : undefined;
  }

  async function current(thread: string) {
    if (stop.signal.aborted || !drafts() || waiting.some((w) => w.thread === thread)) return;
    const seen = await look(thread);
    if (!seen || seen.mail.thread !== thread || stop.signal.aborted) return;
    if ((await observeWhy(thread, seen)) !== undefined) return;
    if (await ctx.stayOut(seen.mail.sender, thread)) return;
    if (!stop.signal.aborted && drafts()) return seen.mail;
  }
  const gate = () => {
    if (ctx.gate === undefined) throw new StoppedError('Not sent: this mailbox has no check before sending.');
    return ctx.gate;
  };
  /** `given`: the runner's permit for it; without the field the draft asks the gate itself. */
  async function write(
    thread: string,
    text: string,
    ref?: string,
    given?: { permit: SendPermit },
  ): Promise<{ mail: Mail; note?: string; draft?: string; stamp?: string | undefined } | undefined> {
    // The operator may have replied or started drafting during the model turn.
    const mail = await current(thread);
    if (!mail || (ref && mail.ref !== ref)) return;
    const made =
      given === undefined
        ? await gate().draft({ thread, text, to: { emails: [mail.sender] } }, (permit) =>
            api.create(mail, address, text, permit),
          )
        : { value: await api.create(mail, address, text, given.permit) };
    // Stopped: it is not written into the mailbox, where it could be sent by hand past the check.
    if (made.value === undefined) return { mail, note: made.note };
    // A reply sent from this draft is Cardea's, not the operator's taking over the thread.
    await storage.set(draftedKey(mail.parent), '1');
    return { mail, ...made.value };
  }
  // The runner swallows delivery errors. Persist one turn before doing network I/O,
  // then flush it from the serial poll loop before advancing the mailbox cursor.
  const hold = (input: HeldReplyDraft) => keepPending({ ...input, text: signed(input.text, s) });
  // A version before PANT-4633 kept a single one, and no list.
  const NO_PENDING: Pending | Pending[] = [];
  const keepPending = (input: Pending) =>
    change('pending', NO_PENDING, (all) => [...[all].flat().filter((one) => one.inReplyTo !== input.inReplyTo), input]);
  const dropPending = ({ inReplyTo }: Pending) =>
    change('pending', NO_PENDING, (all) => [all].flat().filter((one) => one.inReplyTo !== inReplyTo));

  /** Writes the answers that wait for it, or the one to `only`. One that cannot be written holds up no other. */
  async function flush(only?: string) {
    for (const input of [await stored('pending', NO_PENDING)].flat()) {
      const ref = input.inReplyTo;
      if (only !== undefined && ref !== only) continue;
      const key = `answer/${ref}`;
      try {
        await flushOne(input);
        misses.delete(key);
        logged.delete(key);
      } catch (error) {
        const asked = error instanceof MailRequestError ? error : undefined;
        if (asked === undefined && (error instanceof StoppedError || !(error instanceof NotSentError))) throw error;
        const why = asked?.reason ?? 'refused';
        // Its mail was read and answered: only the writing is tried again, never the model.
        await storage.set(`${prefix}seen/${ref}`, '1');
        if (asked?.passing !== false && !givesUp(key)) {
          logOnce(key, `An answer could not be written into the mailbox yet (${why})`);
          continue;
        }
        ctx.onError(new Error(`An answer could not be written into the mailbox and was given up (${why})`));
        await ctx.tell?.(
          'Cardea could not write its answer to a mail into your mailbox and gave up. Look at your newest mails and answer it there yourself.',
        );
        await dropPending(input);
        ctx.resume(input.sessionId);
      }
    }
  }
  async function flushOne(input: Pending) {
    const thread = input.thread.id;
    if (!input.created) {
      const result = await write(thread, input.text, input.inReplyTo);
      if (!result) {
        await dropPending(input);
        ctx.resume(input.sessionId);
        return;
      }
      const { parent, sender: to, subject } = result.mail;
      input.created =
        result.draft === undefined
          ? { draft: '', parent, to, note: `${result.note} ${KEPT_HERE}`, kept: { to, subject, parent } }
          : { draft: result.draft, parent, to, ...(result.stamp === undefined ? {} : { stamp: result.stamp }) };
      await keepPending(input);
    }
    let fresh: string | undefined;
    if (input.created.draft === '' || !waiting.some((w) => w.draft === input.created?.draft)) {
      const { note, kept, to, ...created } = input.created;
      const held = await ctx.mailbox.hold({ ...input, ...(note === undefined ? {} : { stopped: note }), kept, to });
      // One the check stopped waits for a person, whatever the connection does by itself.
      if (kept === undefined) fresh = held;
      else await ctx.tell?.(`A mail draft (${held}) waits for you in Cardea. ${note}`);
      if (!waiting.some((w) => w.held === held)) waiting.push({ held, session: input.sessionId, thread, ...created });
      await save();
    }
    await storage.set(prefix + 'seen/' + input.inReplyTo, '1');
    await dropPending(input);
    // Only the first flush of a new draft may attempt an automatic send.
    if (fresh && api.send && api.draft && autonomy() === 'auto_screen' && ctx.mailbox.automatic) {
      const id = fresh;
      const sent = await ctx.mailbox.automatic(id, (expected, stillAllowed) =>
        sendHeld(id, { automatic: true }, { expected, stillAllowed }),
      );
      if (sent) ctx.resume(input.sessionId);
    }
  }

  /** Routes one message with inbound triage, when the connection has it. */
  async function vet(mail: Mail): Promise<VettedMail | undefined> {
    if (ctx.inbound === undefined) return undefined;
    return ctx.inbound.vet({
      thread: mail.thread,
      messageRef: mail.ref,
      sender: mail.sender,
      text: mail.text,
      mail: mail.meta,
      receivedAt: mail.receivedAt ?? new Date().toISOString(),
    });
  }

  /** Records a message's route once: in the session it was taken into, or with no session at all. */
  function record(ref: string, sessionId: string | undefined): Promise<void> {
    const entry = vetting.get(ref);
    if (entry === undefined || entry.recorded || ctx.inbound === undefined) return Promise.resolve();
    entry.recorded = true;
    return ctx.inbound
      .record(entry.vetted, sessionId, entry.routed)
      .catch(() => ctx.onError(new Error('Inbound triage could not be recorded')));
  }

  /** Gmail no longer knows the cursor: resume from the newest message and note what was skipped. */
  async function noteGap(from: string, to: string) {
    const note: GapNote = { at: new Date().toISOString(), from, to };
    const gaps = JSON.parse((await storage.get(prefix + 'gaps')) ?? '[]') as GapNote[];
    await storage.set(prefix + 'gaps', JSON.stringify([...gaps, note].slice(-GAPS_KEPT)));
    ctx.gap?.(note);
  }

  /** Reads the mailbox's address, its storage prefix and the drafts waiting in it. */
  async function open() {
    const profile = await api.profile();
    address = profile.emailAddress;
    prefix =
      digest((api.namespace ?? '') + (ctx.account === undefined ? address : `${address}\u0000${ctx.account}`)) + '/';
    waiting = JSON.parse((await storage.get(prefix + 'waiting')) ?? '[]') as Waiting[];
    return profile;
  }

  /**
   * Sends one held draft the operator approved (PANT-2940): as Gmail holds it now, with the
   * operator's edits, and only after the leak guard passed it for every recipient. Throws, with
   * nothing sent, when the connection does not send on approval, the draft is gone, or it is refused.
   */
  /**
   * The held draft as Gmail holds it now, the operator's edits included (PANT-3807): what is filed with
   * Human Review. Throws when the draft is gone.
   */
  async function heldDraft(held: string): Promise<HeldDraftContent> {
    const kept = await ctx.mailbox.kept(held);
    if (kept !== undefined) return { text: kept.text, to: [kept.mail.to], subject: kept.mail.subject };
    if (!api.draft) throw new Error('Manage this draft in your mail client');
    if (!prefix) await open();
    const item = waiting.find((w) => w.held === held);
    if (!item) throw new Error('This draft is no longer waiting in Gmail');
    const message = await api.draft(item.draft);
    if (!message || message.threadId !== item.thread) throw new Error('This draft is no longer in Gmail');
    const { text, recipients, clear } = outgoing(message.payload);
    if (!clear) throw new Error(UNCLEAR_TO);
    const subject = header(message.payload, 'subject');
    const attachments = attachmentsOf(message.payload);
    return { text, to: recipients, ...(subject ? { subject } : {}), ...(attachments > 0 ? { attachments } : {}) };
  }

  /**
   * `sendHeld` for an approval given in Human Review (PANT-3807): sends only when the draft is still exactly
   * the approved text to the approved recipients and nothing new was heard in the thread. Every refusal
   * before the send is a `NotSentError`; an error from the send itself may come after the mail left.
   */
  async function sendApproved(
    held: string,
    exact: HeldDraftContent,
    how: { seen?: string } = {},
  ): Promise<{ text: string }> {
    try {
      return await sendHeld(held, how, undefined, exact);
    } catch (error) {
      if (error instanceof SendUnknownError || error instanceof NotSentError) throw error;
      throw new NotSentError(error instanceof Error ? error.message : 'not sent');
    }
  }

  async function sendHeld(
    held: string,
    /** `seen`: what the operator had seen of the conversation when they approved it. */
    how: { automatic?: boolean; seen?: string } = {},
    auto?: { expected: string; stillAllowed: () => Promise<boolean> },
    exact?: HeldDraftContent,
  ): Promise<{ text: string }> {
    if (!sendsOnApproval(autonomy())) throw new Error('This connection does not send mail; Cardea only drafts here');
    const kept = await ctx.mailbox.kept(held);
    if (kept !== undefined) {
      if (auto) throw new Error('This draft needs operator approval');
      return sendKept(held, kept, how, exact);
    }
    const { send, bytes } = api;
    if (!send || !bytes || !api.draft) throw new Error('Manage this draft in your mail client');
    if (!prefix) await open();
    const item = waiting.find((w) => w.held === held);
    if (!item) throw new Error('This draft is no longer waiting in Gmail');
    const message = await api.draft(item.draft);
    if (!message || message.threadId !== item.thread) throw new Error('This draft is no longer in Gmail');
    // What is checked below is what goes out, whatever is typed into the draft meanwhile.
    const mail = await bytes(item.draft);
    if (mail?.id !== message.id) throw new Error('This draft was being edited in Gmail just now; approve it again');
    const { text, recipients, clear } = outgoing(message.payload);
    if (!clear) throw new Error(UNCLEAR_TO);
    if (!text.trim() || recipients.length === 0) throw new Error('This draft has no text or no recipient in Gmail');
    // Only the sender of the message answered can be verified, by that message's own results.
    // A dispatch's first message (PANT-2939) answers nothing, and its new thread has no history to read.
    const history = item.parent === '' ? [] : await api.thread(item.thread);
    const before = item.parent === '' && (item.outbound ?? 0) > 0 ? await api.thread(item.thread) : history;
    const unreadMail = await unreadIn(before, item.parent);
    if (unreadMail !== undefined) throw new StoppedError(`Not sent: ${unreadMail}`);
    const answered = history.find((m) => header(m.payload, 'message-id') === item.parent);
    const sender = answered === undefined ? undefined : senderOf(answered.payload);
    const meta = answered === undefined ? undefined : metadata(answered.payload, s);
    const identities = recipients.map(
      (to): RecipientIdentity =>
        to === sender && meta !== undefined ? mailIdentity(to, meta) : { kind: 'mail', address: to },
    );
    const allowed = (await ctx.outbound?.({ sessionId: item.session, text, recipients: identities })) ?? false;
    if (!allowed) throw new Error('The leak guard refused this draft; edit it in Gmail');
    // The mode may have changed while the draft was read: check it once more, just before the send.
    if (!sendsOnApproval(autonomy())) throw new Error('This connection does not send mail; Cardea only drafts here');
    if (auto) {
      const latest = history.filter((m) => !m.labelIds.includes('DRAFT')).at(-1);
      if (
        !answered ||
        latest !== answered ||
        !sender ||
        recipients.length !== 1 ||
        recipients[0] !== sender ||
        header(message.payload, 'in-reply-to') !== item.parent ||
        message.payload.mimeType !== 'text/plain' ||
        text !== auto.expected.replaceAll('\r', '') ||
        (await ctx.stayOut(sender, item.thread)) ||
        !(await auto.stillAllowed()) ||
        autonomy() !== 'auto_screen' ||
        stop.signal.aborted
      )
        throw new Error('This draft needs operator approval');
    }
    if (exact) {
      const latest = history.findLast((m) => !m.labelIds.includes('DRAFT') && !passesBy(m, address, s));
      const sameTo = [...recipients].sort().join('\n') === [...exact.to].sort().join('\n');
      const subject = header(message.payload, 'subject');
      if (text !== exact.text || !sameTo || subject !== (exact.subject ?? '') || attachmentsOf(message.payload) > 0)
        throw new NotSentError('The draft in Gmail is not the text approved');
      if (item.parent !== '' && latest !== answered) throw new NotSentError('A new message came in the thread');
      // A mail Cardea started (a dispatch, or its follow-up in an earlier thread): anyone writing in the
      // thread since its draft was made means the approval no longer counts.
      if (item.parent === '' && heardIn(await api.thread(item.thread)) > (item.heard ?? 0))
        throw new NotSentError('A new message came in the thread');
      if (stop.signal.aborted) throw new NotSentError('This connection is stopped');
    }
    await gate().send(
      {
        purpose: item.parent !== '' ? 'reply' : (item.outbound ?? 0) > 0 ? 'follow_up' : 'first',
        thread: item.thread,
        text,
        ...(item.parent === '' ? { subject: header(message.payload, 'subject') } : {}),
        to: { emails: recipients, own: address },
        replyId: held,
        ...how,
      },
      (permit) => send(item.draft, { thread: item.thread, text, recipients, raw: mail.raw }, permit),
    );
    // It left: nothing that fails from here on may say otherwise.
    try {
      waiting = waiting.filter((w) => w.held !== held);
      await save();
      ctx.sent?.(item.session, held, !!auto);
    } catch {
      ctx.onError(new Error('A sent mail could not be taken off the waiting list'));
    }
    return { text };
  }

  /**
   * What says that they wrote something in the thread that Cardea has not read: nothing goes on top of it. `parent`: the
   * mail that is answered; without it what counts is what came after our last mail.
   */
  async function unreadIn(messages: Messages, parent: string): Promise<string | undefined> {
    const hidden = await hiddenWhy(messages);
    if (hidden !== undefined) return hidden;
    const talk = messages.filter((m) => !m.labelIds.includes('DRAFT'));
    const answered = parent === '' ? -1 : talk.findIndex((m) => header(m.payload, 'message-id') === parent);
    const from = answered >= 0 ? answered : talk.findLastIndex(isOurs);
    let unreadMail: string | undefined;
    for (const m of talk.slice(from + 1)) {
      if (!isReceived(m) || m.labelIds.some((l) => l === 'SPAM' || l === 'TRASH')) continue;
      if (readMail(m, address, s) === 'passed' || (await isSeen(m.id))) continue;
      // Only a thread that ends with a new mail is read at the next look.
      unreadMail = m === talk.at(-1) && m.labelIds.includes(s.label) ? UNREAD_IN : PASSED_IN;
    }
    return unreadMail;
  }

  /** Sends a draft Cardea kept (s46-approve): the text as it is here, in the thread it belongs to. */
  async function sendKept(
    held: string,
    kept: KeptDraft,
    how: { automatic?: boolean; seen?: string },
    exact?: HeldDraftContent,
  ): Promise<{ text: string }> {
    const { post } = api;
    if (!post) throw new Error('This connection does not send mail; Cardea only drafts here');
    if (!prefix) await open();
    const { mail, thread, contactId } = kept;
    // The approver may have changed the text in Human Review: what they approved is what goes.
    const text = exact?.text ?? kept.text;
    const recipients = [mail.to];
    if (!text.trim()) throw new Error('This draft has no text');
    if (exact && (exact.to.join('\n') !== recipients.join('\n') || mail.subject !== (exact.subject ?? '')))
      throw new NotSentError('The draft in Cardea is not the mail approved');
    const history = thread === '' ? [] : await api.thread(thread);
    const answered =
      mail.parent === '' ? undefined : history.find((m) => header(m.payload, 'message-id') === mail.parent);
    const to: RecipientIdentity =
      answered !== undefined && senderOf(answered.payload) === mail.to
        ? mailIdentity(mail.to, metadata(answered.payload, s))
        : { kind: 'mail', address: mail.to };
    const allowed = (await ctx.outbound?.({ sessionId: kept.session, text, recipients: [to] })) ?? false;
    if (!allowed) throw new Error('The leak guard refused this draft; edit it in Cardea');
    const unreadMail = thread === '' ? undefined : await unreadIn(await api.thread(thread), mail.parent);
    if (unreadMail !== undefined) throw new StoppedError(`Not sent: ${unreadMail}`);
    if (!sendsOnApproval(autonomy())) throw new Error('This connection does not send mail; Cardea only drafts here');
    if (stop.signal.aborted) throw new NotSentError('This connection is stopped');
    const { raw } = written(mail, thread, text);
    // Before it leaves: a stop in between must not make it look like the operator's own mail.
    if (mail.parent !== '') await storage.set(draftedKey(mail.parent), '1');
    let sent: { threadId: string };
    try {
      sent = await gate().send(
        {
          purpose: mail.parent !== '' ? 'reply' : (mail.outbound ?? 0) > 0 ? 'follow_up' : 'first',
          thread,
          text,
          ...(mail.parent === '' ? { subject: mail.subject } : {}),
          to: { contactIds: [contactId], emails: recipients, own: address },
          replyId: held,
          ...how,
        },
        (permit) => post({ thread, text, recipients, raw }, permit),
      );
    } catch (error) {
      if (mail.parent !== '' && !(error instanceof SendUnknownError)) await storage.delete(draftedKey(mail.parent));
      throw error;
    }
    try {
      if (thread === '') await ctx.mailbox.started(held, sent.threadId);
      // A draft that could not be taken out of the mailbox could still be sent there by hand.
      for (const older of waiting.filter((w) => w.held === held)) await leaveBehind(older);
      waiting = waiting.filter((w) => w.held !== held);
      await save();
      ctx.sent?.(kept.session, held, false);
      await clearLeftovers();
    } catch {
      ctx.onError(new Error('A sent mail could not be taken off the waiting list'));
    }
    return { text };
  }

  /** A draft as the bytes of its mail. */
  const written = (mail: KeptMail, thread: string, text: string) =>
    mail.parent === ''
      ? composed(mail.to, address, mail.subject, text, thread === '' ? undefined : thread).message
      : drafted({ sender: mail.to, subject: mail.subject, parent: mail.parent, thread }, address, text).message;

  /**
   * Writes a draft Cardea kept into the mailbox (s46-approve): the yes to it on a connection that only drafts. The
   * operator sends it there. Throws `StoppedError`, with nothing written, when the yes does not name what is out.
   */
  async function writeHeld(held: string, how: { seen?: string } = {}): Promise<void> {
    if (!drafts()) throw new Error('This connection does not draft mail');
    if (stop.signal.aborted) throw new Error('This connection is stopped');
    if (!prefix) {
      if (api.namespace) throw new Error('This mailbox is still being opened; try again in a minute');
      await open();
    }
    const kept = await ctx.mailbox.kept(held);
    if (kept === undefined) throw new Error('This draft is no longer kept in Cardea');
    const { mail, text, thread, contactId } = kept;
    const { compose: start } = api;
    const begun = (await stored('writing', NO_WRITING))[held];
    if (begun !== undefined) {
      // One connection, which the poll is reading with: that looks for it.
      if (api.namespace) throw new Error('This draft was being written into your mailbox; try again in a minute');
      if (await findWritten(held, begun)) return;
    }
    const changed = (await stored('writing', NO_WRITING))[held]?.changed;
    if (mail.parent === '' && !start) throw new Error('This connection only drafts replies');
    // The poll reads an IMAP mailbox over this connection: what it read is on the record, and what it could not is noted.
    if (api.namespace && (await storage.get(hiddenKey(thread)))) throw new StoppedError(`Not written: ${HIDDEN_IN}`);
    const before = thread === '' || api.namespace ? [] : await api.thread(thread);
    const unreadMail = await unreadIn(before, mail.parent);
    if (unreadMail !== undefined) throw new StoppedError(`Not written: ${unreadMail}`);
    const counts =
      mail.parent === ''
        ? { outbound: before.filter((m) => m.labelIds.includes('SENT')).length, heard: heardIn(before) }
        : {};
    const { seen } = how;
    const writing: Writing = {
      thread,
      session: kept.session,
      parent: mail.parent,
      to: mail.to,
      text: digest(text.replaceAll('\r', '')),
      at: Date.now(),
      ...(seen === undefined ? {} : { seen }),
      ...counts,
      ...(changed === undefined ? {} : { changed }),
    };
    const forget = () =>
      change('writing', NO_WRITING, ({ [held]: _, ...others }) =>
        changed && begun !== undefined ? { ...others, [held]: { ...begun, changed } } : others,
      );
    busy.add(held);
    try {
      const made = await gate().draft(
        {
          thread,
          text,
          ...(mail.parent === '' ? { subject: mail.subject } : {}),
          to: { contactIds: [contactId], emails: [mail.to], own: address },
          replyId: held,
          ...(seen === undefined ? {} : { seen }),
        },
        async (permit) => {
          await change('writing', NO_WRITING, (all) => ({ ...all, [held]: writing }));
          try {
            return mail.parent === '' && start
              ? await start(mail.to, address, mail.subject, text, permit, thread === '' ? undefined : thread)
              : { thread, ...(await api.create({ ...mail, sender: mail.to, thread }, address, text, permit)) };
          } catch (error) {
            // Refused, so there is none; after any other error there may be one, which the next yes looks for.
            if (error instanceof NotSentError) await forget();
            throw error;
          }
        },
      );
      if (made.value === undefined) throw new StoppedError(made.note);
      const { draft, stamp, thread: into } = made.value;
      await placeDraft(
        {
          draft,
          ...(stamp === undefined ? {} : { stamp }),
          thread: into,
          session: kept.session,
          held,
          parent: mail.parent,
          ...counts,
        },
        seen,
      );
      await change('writing', NO_WRITING, ({ [held]: _, ...others }) => others);
      if (changed) await tellOfFirst(held);
    } finally {
      busy.delete(held);
    }
    if (!api.namespace) await clearLeftovers();
  }

  /**
   * Prepares a new mail as a draft in the mailbox and holds it for the operator (PANT-2939): to one
   * person, in a thread of its own or in `message.thread`. Nothing is sent: the draft is approved like
   * any other (`sendHeld`) or sent by the operator in Gmail. Throws, with nothing made, when the
   * connection does not draft.
   */
  async function compose(message: ComposeMessage): Promise<{ thread: string; held: string }> {
    if (!api.compose) throw new Error('This connection only drafts replies');
    if (stop.signal.aborted) throw new Error('This connection is stopped');
    if (!drafts()) throw new Error('This connection does not draft mail');
    if (!prefix) await open();
    const text = signed(message.text, s);
    const before = message.thread === undefined ? [] : await api.thread(message.thread);
    const unreadMail = await unreadIn(before, '');
    if (unreadMail !== undefined) throw new StoppedError(`Not written: ${unreadMail}`);
    const sentBefore = before.filter((m) => m.labelIds.includes('SENT')).length;
    const { compose: draft } = api;
    const { value, note } = await gate().draft(
      {
        thread: message.thread ?? '',
        text,
        subject: message.subject,
        to: { contactIds: [message.contactId], emails: [message.to] },
      },
      (permit) => draft(message.to, address, message.subject, text, permit, message.thread),
    );
    // Stopped: no draft, and for a first mail no thread either, until somebody says yes to it.
    const made = value ?? { draft: '', thread: message.thread ?? '', stamp: undefined };
    const counts = { outbound: sentBefore, heard: heardIn(before) };
    const kept = { to: message.to, subject: message.subject, parent: '', ...counts };
    const held = await ctx.mailbox.hold({
      sessionId: message.sessionId,
      thread: { id: made.thread },
      inReplyTo: `dispatch:${message.sessionId}`,
      contactId: message.contactId,
      to: message.to,
      text,
      ...(note === undefined ? {} : { stopped: `${note} ${KEPT_HERE}`, kept }),
    });
    if (note !== undefined) await ctx.tell?.(`A mail draft (${held}) waits for you in Cardea. ${note} ${KEPT_HERE}`);
    waiting.push({
      draft: made.draft,
      ...(made.stamp === undefined ? {} : { stamp: made.stamp }),
      thread: made.thread,
      session: message.sessionId,
      held,
      parent: '',
      ...counts,
    });
    await save();
    return { thread: made.thread, held };
  }

  async function poll(sink: InboundSink) {
    const profile = await open();
    const key = prefix + 'cursor';
    const cursor = await storage.get(key);
    let changes: { refs: Map<string, string>; checkpoint: string | undefined } | undefined;
    if (cursor) {
      changes = await api.changes(cursor);
      if (!changes) {
        await noteGap(cursor, profile.historyId);
        changes = { refs: new Map(), checkpoint: profile.historyId };
      }
    } else {
      // The first run only. The profile was read first, so what lands meanwhile comes in the next poll.
      changes = await api.changes(undefined);
    }
    if (!changes) throw new Error('Mail history unavailable');
    if (drafts()) await flush();
    await reconcile();
    const late = new Map<string, MailRequestError>();
    let inARow = 0;
    const { refs } = changes;
    const changed = [...new Set(refs.values())];
    for (const [n, thread] of changed.entries()) {
      if (stop.signal.aborted) return;
      let messages: Messages;
      try {
        messages = await readThread(thread);
        inARow = 0;
        given = thread;
        misses.delete(thread);
      } catch (error) {
        if (!(error instanceof MailRequestError)) throw error;
        if (!error.passing) {
          // A refusal is an answer: the server is there.
          inARow = 0;
          await leaveOut(thread, refs, error);
          continue;
        }
        late.set(thread, error);
        if (++inARow >= NEVER_GAVE) {
          if (!(await givesLater(changed.slice(n + 1)))) throw error;
          inARow = 0;
          continue;
        }
        if (inARow < SERVER_AWAY || given === undefined) continue;
        if (!(await stillAnswers(given))) throw error;
        inARow = 0;
        continue;
      }
      const seen = await look(thread, messages);
      const blank = await unopened(messages, refs);
      if (!seen || !refs.has(seen.mail.ref) || (await isSeen(seen.mail.ref))) {
        const far = await outlined(messages, refs);
        const owner = blank.length > 0 || far ? await threads.get(thread) : undefined;
        const theirs = owner === 'operator' || owner === 'other_tool';
        if (far && !theirs) await tellNotAnswered(thread, 'long');
        await leaveBlank(blank, !theirs);
        continue;
      }
      const { mail } = seen;
      let why = await observeWhy(thread, seen);
      const theirs = why === 'operator' || why === 'other_tool';
      if (why === 'unread_mail') await tellNotAnswered(thread, seen.hidden ?? 'unread');
      if (why === 'several_wrote') await tellNotAnswered(thread, 'several', mail.ref);
      await leaveBlank(blank, why !== 'unread_mail' && !theirs);
      if (seen.mismatch) mismatches.add(mail.ref);
      if (why === undefined && (await ctx.stayOut(mail.sender, thread))) continue;
      // What they wrote before it and nobody read yet is heard first, and answered with the newest. Where nothing is
      // answered only what is new counts, and in a thread of somebody else's only what came after their last mail.
      const older = seen.older
        .filter(
          (one) =>
            why === undefined || why === 'several_wrote' || (refs.has(one.mail.ref) && !(theirs && one.answered)),
        )
        .map((one) => one.mail);
      for (const one of older) {
        const vetted = theirs ? undefined : await vet(one);
        const stops = vetted === undefined ? undefined : stopsDraft(vetted);
        await handOver(sink, one, why ?? stops ?? 'with_newest', vetted);
        why ??= stops;
      }
      // Before anything could be drafted, in every mode (G23): a thread the operator or another tool
      // answers is read for its owner only, and Spam for scam records only (G14).
      const vetted = theirs ? undefined : await vet(mail);
      // The context-first ask (PANT-2946): the operator's own lines are the draft, so the model takes no turn.
      if (vetted !== undefined) why ??= stopsDraft(vetted) ?? (vetted.ask === undefined ? undefined : 'context_ask');
      await handOver(sink, mail, why, vetted);
      for (const one of older) await storage.set(`${prefix}seen/${one.ref}`, '1');
      if (why === undefined || why === 'context_ask') await flush(mail.ref);
      await storage.set(`${prefix}seen/${mail.ref}`, '1');
    }
    // Not one thread was ever given: that is the server, however long it takes.
    const last = [...late.values()].at(-1);
    if (last !== undefined && late.size >= SERVER_AWAY && given === undefined) throw last;
    // Asked for again in the next poll, so the place in the mailbox is not kept yet; what was read is not read twice.
    let again = false;
    for (const [thread, error] of late) {
      if (givesUp(thread)) await leaveOut(thread, refs, error);
      else again = true;
    }
    if (!again) await storage.set(key, changes.checkpoint ?? profile.historyId);
  }

  /** Why triage lets nothing be drafted after this mail. */
  const stopsDraft = ({ decision, quarantinedThread }: VettedMail): ObserveReasonNote | undefined =>
    decision.mayDraft && !quarantinedThread ? undefined : decision.held ? 'held' : 'quarantined';

  /** Hands one mail to the runner: for an answer, or with the reason why it is only heard. */
  async function handOver(
    sink: InboundSink,
    mail: Mail,
    why: ObserveReasonNote | undefined,
    vetted: VettedMail | undefined,
  ) {
    const { thread } = mail;
    if (vetted !== undefined) vetting.set(mail.ref, { vetted, routed: why !== 'spam', recorded: false });
    // A reply to a thread a dispatch started is an outcome, whatever the connection does with it.
    await ctx.dispatch
      ?.inbound({ thread, ref: mail.ref, scam: vetted?.decision.route === 'quarantine_scam' })
      .catch(() => ctx.onError(new Error('Dispatch outcome could not be recorded')));
    if (why !== 'spam' && vetted?.decision.route !== 'quarantine_scam') {
      await ctx.onePager
        ?.inbound({ sender: mail.sender, text: mail.text })
        .catch(() => ctx.onError(new Error('A one-page summary could not be filed')));
    }
    if (why !== undefined) observing.set(mail.ref, why);
    if (mail.receivedAt !== undefined) received.set(mail.ref, mail.receivedAt);
    beginnings.set(mail.ref, {
      identity: mailIdentity(mail.sender, mail.meta),
      ...(vetted === undefined ? {} : { inbound: { route: vetted.decision.route, seller: vetted.decision.seller } }),
    });
    try {
      await sink({
        type: 'message',
        thread: { id: thread },
        messageRef: mail.ref,
        author: { id: mail.sender },
        direct: true,
        attachments: 0,
        text: mail.text,
        mail: mail.meta,
      });
      await ctx.settled();
      await Promise.all(announcing);
      // Taken into no session (none could be opened): a quarantine is still stored.
      await record(mail.ref, undefined);
    } finally {
      mismatches.delete(mail.ref);
      observing.delete(mail.ref);
      beginnings.delete(mail.ref);
      received.delete(mail.ref);
      vetting.delete(mail.ref);
    }
  }

  /** Whether the server gives one of the later threads, when it gave none so far. Each has its turn, some at a time. */
  async function givesLater(later: readonly string[]): Promise<boolean> {
    for (let n = 0; n < Math.min(PROBES, later.length); n++) {
      const thread = later[probed++ % later.length] ?? '';
      if (!(await stillAnswers(thread))) continue;
      given = thread;
      return true;
    }
    return false;
  }

  /** Whether the server gives, or refuses for good, a thread it gave before. One it does not give is asked no more. */
  async function stillAnswers(thread: string): Promise<boolean> {
    try {
      await api.thread(thread);
      return true;
    } catch (error) {
      if (!(error instanceof MailRequestError)) throw error;
      if (error.passing) given = undefined;
      return !error.passing;
    }
  }

  /**
   * The operator hears once of each thread Cardea would answer in, were it not for the other mails in it. `now`: the
   * newest of several, because a thread is answered in again after them, and it can happen once more.
   */
  async function tellNotAnswered(thread: string, what: keyof typeof NOT_ANSWERED, now = '1'): Promise<void> {
    const told = `${prefix}${what === 'several' ? 'several' : 'hidden'}/${thread}`;
    if ((await storage.get(told)) === now) return;
    const then = what === 'several' ? 'does not answer them' : 'writes nothing in that thread';
    await ctx.tell?.(
      `${NOT_ANSWERED[what]}, so Cardea ${then}. Look at your newest mails and answer it there yourself.`,
    );
    await storage.set(told, now);
  }
  /** Notes that a thread has a mail nobody read. */
  const hiddenKey = (thread: string) => `${prefix}hidden-in/${thread}`;

  /** Mails that came and that Cardea cannot read are noted, so nothing is written on top of them, and told. */
  async function leaveBlank(mails: Messages, tell: boolean): Promise<void> {
    if (mails.length === 0) return;
    const textless = mails.filter((m) => !nameless(m));
    if (textless.length > 0) {
      const why = textless.some(headersOnly) ? 'size_cap' : 'no_text';
      ctx.onError(new Error(`A mail could not be read and was left out (${why})`));
    }
    if (tell)
      await tellUnreadable(
        textless.length > 0
          ? 'A mail came in that Cardea cannot read.'
          : 'A mail came in whose sender Cardea cannot read, or cannot write to.',
      );
    for (const { id, threadId } of mails) {
      await storage.set(hiddenKey(threadId), '1');
      await storage.set(`${prefix}left-out/${id}`, '1');
    }
  }

  /** The operator hears of mail that cannot be read, once a day at most. */
  async function tellUnreadable(what: string): Promise<void> {
    const told = `${prefix}unreadable`;
    if (Date.now() - Number((await storage.get(told)) ?? 0) < UNREADABLE_AGAIN_MS) return;
    await ctx.tell?.(
      `${what} Nothing was done with it: look at it in your mailbox. You get this notice once a day at most, so there may be more of them.`,
    );
    await storage.set(told, String(Date.now()));
  }

  /**
   * One thread that cannot be read is left out, noted and told; what comes after it is read. Its mails do not count as
   * read, so nothing is ever sent on top of them.
   */
  async function leaveOut(thread: string, refs: ReadonlyMap<string, string>, error: MailRequestError): Promise<void> {
    misses.delete(thread);
    const unnoted: string[] = [];
    for (const [ref, of] of refs) {
      const noted = `${prefix}left-out/${ref}`;
      if (of === thread && !(await storage.get(noted))) unnoted.push(noted);
    }
    if (unnoted.length === 0) return;
    ctx.onError(new Error(`A mail thread could not be read and was left out (${error.reason})`));
    // Noted only once the operator was told: after a stop in between they are told twice rather than never.
    await tellUnreadable('A mail came in that Cardea cannot read.');
    for (const noted of unnoted) await storage.set(noted, '1');
  }

  /** The runner took a message into a session: publish a pending change of its thread's owner there. */
  function taken(event: Extract<InboundEvent, { type: 'message' }>, sessionId: string, contactId: string) {
    if (mismatches.delete(event.messageRef)) ctx.mismatch?.(sessionId);
    const ask = vetting.get(event.messageRef)?.vetted.ask;
    if (ask !== undefined && observing.get(event.messageRef) === 'context_ask') {
      // Held like a model reply would be: persisted now, written to Gmail by the flush after the hand-over.
      const holding = hold({ sessionId, thread: event.thread, inReplyTo: event.messageRef, contactId, text: ask.text })
        .catch(() => ctx.onError(new Error('The context-first ask could not be held')))
        .finally(() => announcing.delete(holding));
      announcing.add(holding);
    }
    const routed = record(event.messageRef, sessionId);
    const work = threads.announce(event.thread.id).then(
      (change) => {
        if (change !== undefined) ctx.announce?.(sessionId, change);
      },
      () => ctx.onError(new Error('Gmail thread owner unavailable')),
    );
    const recorded = routed.finally(() => announcing.delete(recorded));
    announcing.add(recorded);
    const tracked = work.finally(() => announcing.delete(tracked));
    announcing.add(tracked);
  }

  const interval = () => Math.round(s.poll_seconds * 1000 * (0.9 + 0.2 * (ctx.random ?? Math.random)()));

  const parts: MessageChannelParts = {
    traits: { kind: 'message', features: ['text', 'threads'] },
    identity: { kind: 'email', assurance: 'claimed', selfPairing: false },
    limits: { maxTextLength: 32000 },
    async listen(sink, signal) {
      const running = AbortSignal.any([signal, stop.signal]);
      while (!running.aborted) {
        try {
          await poll(sink);
          if (api.wait && !running.aborted) {
            await api.wait(running);
            continue;
          }
        } catch (error) {
          // The mailbox did not answer, so what it did not give before says nothing about a single mail.
          misses.clear();
          if (!running.aborted)
            ctx.onError(
              error instanceof StoppedError
                ? error
                : new Error(
                    api.namespace
                      ? 'IMAP synchronization failed'
                      : `Gmail synchronization failed${error instanceof MailRequestError || error instanceof CalendarReadError ? ` (${error.reason})` : ''}`,
                  ),
            );
        }
        if (running.aborted) return;
        await (
          ctx.wait?.(running) ?? delay(api.wait ? s.poll_seconds * 1000 : interval(), undefined, { signal: running })
        ).catch(() => {});
      }
    },
    async deliver(thread, text, permit, ref) {
      if (!address) address = (await api.profile()).emailAddress;
      const result = await write(thread.id, text, ref, { permit });
      if (result?.draft === undefined) throw new Error('Mail thread unavailable');
      return { messageRef: result.draft };
    },
    async dispose() {
      stop.abort();
      api.close?.();
    },
  };
  /**
   * Sends one mail from this mailbox to this mailbox's own address, the one Gmail reports for the account
   * (the operator's daily brief, PANT-3340). The recipient is never a parameter, so nothing a caller wrote
   * and no stored address can redirect it; the draft is sent at once and never held. Throws, with nothing
   * sent, when the connection cannot compose and send, or the account has no address.
   */
  async function toSelf(subject: string, text: string): Promise<void> {
    if (!api.compose || !api.send) throw new Error('This connection cannot send mail');
    if (stop.signal.aborted) throw new Error('This connection is stopped');
    const own = (await api.profile()).emailAddress;
    if (typeof own !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(own)) throw new Error('This mailbox has no address');
    address = own;
    const permits = ownMailboxPermits(own, text);
    const made = await api.compose(own, own, subject, text, permits.draft);
    await api.send(made.draft, { thread: '', text, recipients: [own] }, permits.send);
  }

  return {
    parts,
    hold,
    poll,
    /** `automatic`: a setting sends it, nobody approved this text. */
    sendHeld: (held: string, how: { automatic?: boolean; seen?: string } = {}) => sendHeld(held, how),
    writeHeld,
    heldDraft,
    sendApproved,
    compose,
    toSelf,
    taken,
    interval,
    /** Why the runner should only observe this message, while it is being handed over. */
    observing: (messageRef: string) => observing.get(messageRef),
    /** What `host.begin` is told about the sender of a message, while it is being handed over. */
    beginning: (messageRef: string) => beginnings.get(messageRef),
    /** When a message reached the mailbox, while it is being handed over. */
    receivedAt: (messageRef: string) => received.get(messageRef),
  };
}
